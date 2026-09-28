import {Request, Response} from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import User from '../models/User.js';
import OTP, { type IOTP } from '../models/OTP.js';
import Service from '../models/Service.js';
import { buildProviderApplicationStatus } from '../services/providerApplicationStatus.service.js';
import {logSecurityEvent} from '../utils/security.js';
import {getClientIp, logAudit} from '../utils/audit.js';
import {buildFlexibleRegex, buildPhoneCandidates, normalizeEthiopianPhone} from '../utils/phoneUtils.js';
import {generateOTP, sendOTP} from '../services/sms.service.js';
import { cacheService } from '../services/cache.service.js';
import { issueSession } from '../utils/session.js';

const JWT_SECRET = process.env.JWT_SECRET!;

export const quickRegister = async (req: Request, res: Response) => {
    try {
        const { phone, firstName, fatherName } = req.body;
        if (!phone || !firstName || !fatherName) {
            return res.status(400).json({ message: 'Missing required fields: phone, firstName, fatherName' });
        }

        const normalizedPhone = normalizeEthiopianPhone(phone);
        const existingUser = await User.findOne({ phone: normalizedPhone });
        if (existingUser) {
            const token = jwt.sign({ id: existingUser._id, role: existingUser.role }, JWT_SECRET, { expiresIn: '2h' });
            res.cookie('qf_token', token, {
                httpOnly: true,
                sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
                secure: process.env.NODE_ENV === 'production',
                maxAge: 2 * 60 * 60 * 1000,
                path: '/'
            });

            return res.status(200).json({
                token,
                userId: existingUser._id,
                role: existingUser.role,
                message: 'Welcome back!',
                phoneVerified: existingUser.phoneVerified || false
            });
        }

        const user = await User.create({
            phone: normalizedPhone,
            firstName: firstName.toUpperCase(),
            fatherName: fatherName.toUpperCase(),
            grandfatherName: '', // Optional
            phoneVerified: false,
            role: 'CUSTOMER',
            verificationStatus: 'NONE'
        });

        const token = jwt.sign({ id: user._id, role: user.role }, JWT_SECRET, { expiresIn: '2h' });
        res.cookie('qf_token', token, {
            httpOnly: true,
            sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
            secure: process.env.NODE_ENV === 'production',
            maxAge: 2 * 60 * 60 * 1000,
            path: '/'
        });

        void logAudit({
            userId: user._id,
            userRole: 'CUSTOMER',
            action: 'QUICK_REGISTER',
            resource: 'User',
            resourceId: user._id,
            details: { phone: normalizedPhone, firstName, fatherName },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        res.status(201).json({
            token,
            userId: user._id,
            role: user.role,
            message: 'Account created! Start booking.',
            phoneVerified: false
        });
    } catch (error: any) {
        if (error?.code === 11000) {
            return res.status(400).json({ message: 'Phone already registered' });
        }
        res.status(500).json({ message: error.message });
    }
};

// Traditional Register - Keep for backward compatibility
export const register = async (req: Request, res: Response) => {
    try {
        const { firstName, fatherName, grandfatherName, phone, password } = req.body;

        // Validate required fields
        if (!phone || !firstName || !fatherName) {
            return res.status(400).json({ message: 'Missing required fields: phone, firstName, fatherName' });
        }

        const normalizedPhone = normalizeEthiopianPhone(phone);

        // Validate phone format
        if (!/^(09|07)\d{8}$/.test(normalizedPhone)) {
            return res.status(400).json({ message: 'Phone number must start with 09 or 07 and be 10 digits long' });
        }

        const existingUser = await User.findOne({ phone: normalizedPhone });
        if (existingUser) {
            return res.status(400).json({ message: 'Phone already registered' });
        }

        if (!password || password.length < 4) {
            return res.status(400).json({ message: 'Password must be at least 4 characters' });
        }

        const hashed = await bcrypt.hash(password, 10);
        const user = await User.create({
            firstName,
            fatherName,
            grandfatherName: grandfatherName || '',
            phone: normalizedPhone,
            password: hashed,
            role: 'CUSTOMER',
            phoneVerified: false,
            verificationStatus: 'NONE'
        });

        // Non-blocking audit log for better performance
        void logAudit({
            userId: user._id,
            userRole: 'CUSTOMER',
            action: 'REGISTER',
            resource: 'User',
            resourceId: user._id,
            details: { phone: normalizedPhone, firstName, fatherName },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        res.status(201).json({
            id: user._id,
            firstName: user.firstName,
            role: user.role
        });
    } catch (error: any) {
        if (error?.code === 11000) {
            return res.status(400).json({ message: 'Phone already registered' });
        }
        res.status(500).json({ message: error.message });
    }
};

export const login = async (req: Request, res: Response) => {
    try {
        const { phone, password, role } = req.body;
        const normalizedPhone = normalizeEthiopianPhone(phone);

        // Optimized: Try exact match first (fastest path for 95%+ of logins)
        let user: any = await User.findOne({ phone: normalizedPhone }).select('_id phone password role isActive isFrozen frozenReason deletedAt isAssistedUser').lean();

        // Fallback: Try alternative formats only if exact match fails
        if (!user) {
            const candidates = buildPhoneCandidates(normalizedPhone);
            const regexes = candidates.map(buildFlexibleRegex).filter(Boolean) as RegExp[];
            const orConditions = [
                ...candidates.map(candidate => ({ phone: candidate })),
                ...regexes.map(regex => ({ phone: { $regex: regex } }))
            ];
            const query = orConditions.length > 0 ? { $or: orConditions } : { phone: normalizedPhone };
            user = await User.findOne(query).select('_id phone password role isActive isFrozen frozenReason deletedAt isAssistedUser').lean();
        }

        if (!user || user.deletedAt) {
            // Fire-and-forget: security log should not delay 401 response
            void logSecurityEvent({
                type: 'LOGIN_FAILED',
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                path: req.originalUrl,
                method: req.method,
                message: 'Login failed - user not found',
                meta: { phone: String(phone || '') }
            });
            // Says plainly that there is no account rather than blaming the
            // password. Telling the two cases apart lets someone probe which
            // numbers are registered, but registration already answers that
            // ("Phone already registered") and so does /auth/request-otp, so
            // being vague here only misled people who had never signed up.
            return res.status(401).json({
                error: 'NO_ACCOUNT',
                message: 'No account found for this phone number. Please register first.',
                messageAm: 'በዚህ ስልክ ቁጥር መለያ አልተገኘም። እባክዎ መጀመሪያ ይመዝገቡ።'
            });
        }

        // Check if this is a staff-assisted user (no password)
        if (user.isAssistedUser && !user.password) {
            return res.status(403).json({
                error: 'STAFF_ASSISTED_ACCOUNT',
                message: 'This phone number is registered for staff-assisted bookings only. To book online, please verify your phone and set a password.',
                requiresUpgrade: true,
                isAssistedUser: true
            });
        }

        // Check if user has no password (edge case)
        if (!user.password) {
            return res.status(403).json({
                message: 'No password set for this account. Please verify your phone to set a password, or contact support.',
                passwordNotSet: true
            });
        }

        const match = await bcrypt.compare(password, user.password);
        if (!match) {
            // Fire-and-forget: security log should not delay 401 response
            void logSecurityEvent({
                type: 'LOGIN_FAILED',
                userId: String(user._id),
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                path: req.originalUrl,
                method: req.method,
                message: 'Login failed - incorrect password',
                meta: { phone: String(phone || '') }
            });
            // Someone who signed up through Telegram has a password of random
            // bytes, so "incorrect password" is true and useless: there is no
            // password for them to remember or mistype. Name the actual
            // situation so the client can offer to set one instead of letting
            // them retry something unguessable.
            if (user.telegramId && user.passwordSet === false) {
                return res.status(401).json({
                    error: 'PASSWORD_NOT_SET',
                    message: 'This account was created in Telegram. Set a password to sign in here.',
                    messageAm: 'ይህ መለያ በቴሌግራም ነው የተፈጠረው። እዚህ ለመግባት የይለፍ ቃል ያዘጋጁ።'
                });
            }

            return res.status(401).json({
                error: 'WRONG_PASSWORD',
                message: 'Incorrect password. Please try again or reset it.',
                messageAm: 'የተሳሳተ የይለፍ ቃል። እባክዎ ዳግም ይሞክሩ ወይም ያስተካክሉት።'
            });
        }

        // Check role BEFORE checking isActive - so we show "wrong login page" instead of "pending approval"
        if (role) {
            const normalizedRole = String(role).toUpperCase();
            if (!['ADMIN', 'STAFF', 'CUSTOMER', 'PROVIDER'].includes(normalizedRole)) {
                return res.status(400).json({ message: 'Invalid role' });
            }
            if (user.role !== normalizedRole) {
                // Provide specific message based on role mismatch
                let message = 'Wrong account type. ';
                if (normalizedRole === 'CUSTOMER' && user.role !== 'CUSTOMER') {
                    message += 'Use business login instead.';
                } else if (normalizedRole !== 'CUSTOMER' && user.role === 'CUSTOMER') {
                    message += 'Use customer login instead.';
                } else if (user.role === 'PROVIDER') {
                    message += 'Providers must use the business login page.';
                } else {
                    message += 'Please use the correct login page.';
                }
                return res.status(400).json({ message });
            }
        }

        // Frozen (declined) and pending accounts are both refused, but only once
        // the password has been verified: the decline reason is the admin's
        // note, and it used to be readable by anyone who knew the phone number.
        if (user.isFrozen) {
            const reason = user.frozenReason || 'No reason provided';
            return res.status(403).json({
                error: 'PROVIDER_DECLINED',
                message: `Your provider registration has been declined. Reason: ${reason}`,
                reason,
                providerStatus: user.role === 'PROVIDER'
                    ? await buildProviderApplicationStatus(String(user._id), 'DECLINED', reason)
                    : undefined
            });
        }

        // Check isActive AFTER role validation
        if (user.isActive === false) {
            // Provide specific message for providers waiting approval
            if (user.role === 'PROVIDER') {
                // The status payload lets the client show where the application
                // stands instead of only an error string.
                return res.status(403).json({
                    error: 'PROVIDER_PENDING',
                    message: 'Your provider registration is pending admin approval. You will be notified once approved.',
                    providerStatus: await buildProviderApplicationStatus(String(user._id), 'PENDING')
                });
            }
            return res.status(403).json({ message: 'Account deactivated. Contact support.' });
        }

        let token: string;
        if (user.role === 'PROVIDER') {
            token = issueSession(res, user);
        } else {
            const isCustomer = user.role === 'CUSTOMER';
            const tokenExpiry = isCustomer ? '7d' : '2h';
            const cookieMaxAge = isCustomer ? 7 * 24 * 60 * 60 * 1000 : 2 * 60 * 60 * 1000;

            token = jwt.sign({ id: user._id, role: user.role }, JWT_SECRET, { expiresIn: tokenExpiry });
            res.cookie('qf_token', token, {
                httpOnly: true,
                sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
                secure: process.env.NODE_ENV === 'production',
                maxAge: cookieMaxAge,
                path: '/'
            });
        }

        // Non-blocking audit log (fire-and-forget for better performance)
        void logAudit({
            userId: user._id,
            userRole: user.role as any,
            action: 'LOGIN',
            resource: 'User',
            resourceId: user._id,
            details: { phone: normalizedPhone, role: user.role },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        res.json({ role: user.role, token });
    } catch (error: any) {
        if (error?.code === 11000) {
            return res.status(400).json({ message: 'Phone already registered' });
        }
        res.status(500).json({ message: error.message });
    }
};

export const registerStaff = async (req: Request, res: Response) => {
    try {
        const { firstName, fatherName, grandfatherName, phone, password, serviceId, serviceIds, subCity, woreda, deskNumber, roleTitle } = req.body;
        const normalizedPhone = normalizeEthiopianPhone(phone);

        if (!/^(09|07)\d{8}$/.test(String(normalizedPhone))) {
            return res.status(400).json({ message: 'Phone number must be 10 digits and start with 09 or 07' });
        }

        // Validate password for business user: minimum 6 characters with at least one letter and one number
        if (!password || password.length < 6) {
            return res.status(400).json({ message: 'Password must be at least 6 characters' });
        }
        if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
            return res.status(400).json({ message: 'Password must contain at least one letter and one number' });
        }

        const existingUser = await User.findOne({ phone: normalizedPhone });
        if (existingUser) {
            return res.status(400).json({ message: 'Phone already registered' });
        }

        const requestedServiceIds = Array.isArray(serviceIds)
            ? serviceIds
            : (serviceId ? [serviceId] : []);

        if (requestedServiceIds.length === 0) {
            return res.status(400).json({ message: 'Service assignment is required for staff' });
        }

        const services = await Service.find({ _id: { $in: requestedServiceIds }, deletedAt: null });
        if (services.length !== requestedServiceIds.length) {
            return res.status(404).json({ message: 'Service not found' });
        }

        const primaryService = services[0];
        if ((subCity && subCity !== primaryService.subCity) || (woreda && woreda !== primaryService.woreda)) {
            return res.status(400).json({ message: 'Assigned location does not match service' });
        }
        if (deskNumber) {
            const desk = Number(deskNumber);
            const maxDeskCount = services.reduce((max, service) => Math.max(max, service.deskCount || 1), 1);
            if (!Number.isFinite(desk) || desk < 1 || desk > maxDeskCount) {
                return res.status(400).json({ message: 'Invalid desk assignment' });
            }
        }

        const hashed = await bcrypt.hash(password, 10);
        const user = await User.create({
            firstName,
            fatherName,
            grandfatherName,
            phone: normalizedPhone,
            password: hashed,
            role: 'STAFF',
            assignedServiceId: primaryService._id,
            assignedServiceIds: services.map(service => service._id),
            assignedSubCity: primaryService.subCity,
            assignedWoreda: primaryService.woreda,
            assignedDeskNumber: deskNumber ? Number(deskNumber) : undefined,
            staffRoleTitle: roleTitle
        });

        const adminUser = (req as any).user;
        // Non-blocking audit log
        void logAudit({
            userId: adminUser?.id,
            userRole: adminUser?.role || 'ADMIN',
            action: 'STAFF_CREATE',
            resource: 'User',
            resourceId: user._id,
            details: { phone: normalizedPhone, firstName, serviceIds: requestedServiceIds },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        res.status(201).json({
            id: user._id,
            firstName: user.firstName,
            role: user.role
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const logout = async (req: Request, res: Response) => {
    // Blacklist the current token so it can't be replayed even if the cookie is captured
    const headerToken = req.headers.authorization?.split(' ')[1];
    const cookieHeader = req.headers.cookie || '';
    const cookieToken = cookieHeader.split(';').map(p => p.trim()).find(p => p.startsWith('qf_token='))?.slice('qf_token='.length);
    const activeToken = headerToken || (cookieToken ? decodeURIComponent(cookieToken) : undefined);

    if (activeToken) {
        try {
            const decoded = jwt.decode(activeToken) as { exp?: number } | null;
            const nowSecs = Math.floor(Date.now() / 1000);
            const remainingTtl = decoded?.exp ? Math.max(0, decoded.exp - nowSecs) : 7 * 24 * 3600;
            if (remainingTtl > 0) {
                const tokenHash = crypto.createHash('sha256').update(activeToken).digest('hex');
                void cacheService.blacklistToken(tokenHash, remainingTtl);
            }
        } catch {
            // Non-critical — don't block logout if blacklisting fails
        }
    }

    res.clearCookie('qf_token', {
        httpOnly: true,
        sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/'
    });
    res.json({ success: true });
};

// ========== OTP VERIFICATION ENDPOINTS ==========

/**
 * Request OTP - Send verification code via SMS
 */
export const requestOTP = async (req: Request, res: Response) => {
    try {
        const { phone, purpose = 'PHONE_VERIFICATION', lang } = req.body;

        if (!phone || typeof phone !== 'string') {
            return res.status(400).json({ message: 'Phone number is required' });
        }

        const normalizedPhone = normalizeEthiopianPhone(phone);

        if (!/^(09|07)\d{8}$/.test(normalizedPhone)) {
            return res.status(400).json({ message: 'Phone number must start with 09 or 07 and be 10 digits long' });
        }

        // Parallel: user existence check + active OTP check
        const [user, existingOTP] = await Promise.all([
            User.findOne({ phone: normalizedPhone }).select('_id role preferredLanguage').lean(),
            OTP.findOne({ phone: normalizedPhone, purpose, verified: false, expiresAt: { $gt: new Date() } })
                .sort({ createdAt: -1 }).lean()
        ]);

        if (!user) {
            return res.status(404).json({ message: 'User not found. Please register first.' });
        }

        let otpCode: string;
        let expiresAt: Date;

        if (existingOTP) {
            otpCode = existingOTP.otp;
            expiresAt = existingOTP.expiresAt;
        } else {
            // Rate limiting: Max 3 NEW OTP requests per phone per hour
            const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
            const recentOTPs = await OTP.countDocuments({
                phone: normalizedPhone,
                createdAt: { $gte: oneHourAgo }
            });

            if (recentOTPs >= 3) {
                const minutesRemaining = Math.ceil((60 - (Date.now() - oneHourAgo.getTime()) / 60000));
                return res.status(429).json({
                    message: `Too many verification requests. Please try again in ${minutesRemaining} minutes.`,
                    retryAfter: minutesRemaining * 60
                });
            }

            otpCode = generateOTP();
            expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

            // Fire-and-forget old OTP cleanup — create new one immediately
            void OTP.deleteMany({ phone: normalizedPhone, purpose, verified: false });

            await OTP.create({
                phone: normalizedPhone,
                otp: otpCode,
                purpose,
                expiresAt,
                attempts: 0,
                verified: false,
                smsSent: false
            });
        }

        const resolvedLang: 'am' | 'en' = (lang === 'en' || lang === 'am') ? lang : ((user as any).preferredLanguage || 'am');

        // Respond immediately — OTP is in DB, SMS delivery is fire-and-forget
        const timeRemaining = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
        const minutesRemaining = Math.ceil(timeRemaining / 60);

        res.status(200).json({
            message: existingOTP
                ? `Verification code resent. Code expires in ${minutesRemaining} minute${minutesRemaining !== 1 ? 's' : ''}.`
                : `Verification code sent to ${normalizedPhone}. Valid for 5 minutes.`,
            expiresIn: timeRemaining,
            phone: normalizedPhone.replace(/(\d{2})(\d{4})(\d{4})/, '$1****$3')
        });

        // Fire-and-forget: SMS delivery, OTP status update, lang preference, audit
        void (async () => {
            try {
                const [smsSent] = await Promise.all([
                    sendOTP(normalizedPhone, otpCode, resolvedLang),
                    (lang === 'en' || lang === 'am')
                        ? User.findByIdAndUpdate((user as any)._id, { preferredLanguage: lang })
                        : Promise.resolve(null)
                ]);

                await OTP.findOneAndUpdate(
                    { phone: normalizedPhone, otp: otpCode, purpose, verified: false },
                    { smsSent, smsFailureReason: smsSent ? undefined : 'SMS service failed or disabled' }
                );

                if (!smsSent) {
                    console.error('[OTP] Failed to send SMS to', normalizedPhone);
                } else {
                    console.log(`[OTP] SMS sent to ${normalizedPhone}`);
                }

                void logAudit({
                    userId: (user as any)._id,
                    userRole: (user as any).role,
                    action: 'OTP_REQUESTED',
                    resource: 'OTP',
                    details: { phone: normalizedPhone, purpose, isReused: !!existingOTP },
                    ip: getClientIp(req),
                    userAgent: req.headers['user-agent']
                });
            } catch (err: any) {
                console.error('[OTP] Post-response error:', err.message);
            }
        })();
    } catch (error: any) {
        console.error('[OTP] Error requesting OTP:', error);
        res.status(500).json({ message: 'Failed to send verification code' });
    }
};

/**
 * Verify OTP - Validate the code and mark phone as verified
 */
export const verifyOTP = async (req: Request, res: Response) => {
    try {
        const { phone, otp, purpose = 'PHONE_VERIFICATION' } = req.body;

        if (!phone || !otp || typeof phone !== 'string' || typeof otp !== 'string') {
            return res.status(400).json({ message: 'Phone and OTP are required' });
        }

        const normalizedPhone = normalizeEthiopianPhone(phone);

        // Find the most recent un verified OTP
        const otpRecord = await OTP.findOne({
            phone: normalizedPhone,
            purpose,
            verified: false,
            expiresAt: { $gt: new Date() }
        }).sort({ createdAt: -1 });

        if (!otpRecord) {
            return res.status(400).json({
                message: 'Invalid or expired code. Request a new verification code.',
                messageAm: 'ልክ ያልሆነ ወይም የጊዜው ያለፈበት ኮድ። አዲስ ኮድ ይጠይቁ።',
                error: 'OTP_NOT_FOUND'
            });
        }

        // Check attempts (max 5)
        if (otpRecord.attempts >= 5) {
            await OTP.deleteOne({ _id: otpRecord._id });
            return res.status(429).json({
                message: 'Too many failed attempts. Request a new code.',
                messageAm: 'ብዙ የተሳሳቱ ሙከራዎች። አዲስ ኮድ ይጠይቁ።',
                error: 'MAX_ATTEMPTS_EXCEEDED'
            });
        }

        // Verify OTP
        if (otpRecord.otp !== otp) {
            otpRecord.attempts += 1;
            await otpRecord.save();

            const attemptsLeft = 5 - otpRecord.attempts;
            return res.status(400).json({
                message: `Invalid code. ${attemptsLeft} attempt${attemptsLeft !== 1 ? 's' : ''} remaining.`,
                messageAm: `ልክ ያልሆነ ኮድ። ${attemptsLeft} ሙከራዎች ይቀራሉ።`,
                attemptsRemaining: attemptsLeft,
                error: 'INVALID_OTP'
            });
        }

        // OTP is correct - Mark as verified
        otpRecord.verified = true;
        await otpRecord.save();

        // Update user's phone verification status
        const user = await User.findOne({ phone: normalizedPhone });
        if (user) {
            user.phoneVerified = true;
            user.phoneVerifiedAt = new Date();
            user.verificationStatus = 'PHONE_ONLY';
            await user.save();

            // Non-blocking audit log
            void logAudit({
                userId: user._id,
                userRole: user.role as any,
                action: 'PHONE_VERIFIED',
                resource: 'User',
                resourceId: user._id,
                details: { phone: normalizedPhone },
                ip: getClientIp(req),
                userAgent: req.headers['user-agent']
            });
        }

        res.status(200).json({
            message: 'Phone verified successfully! ✓',
            messageAm: 'ስልክ በተሳካ ሁኔታ ተረጋግጧል! ✓',
            phoneVerified: true
        });
    } catch (error: any) {
        console.error('[OTP] Error verifying OTP:', error);
        res.status(500).json({ message: 'Failed to verify code' });
    }
};

/**
 * Helper function to verify OTP without HTTP response
 * Returns true if OTP is valid, false otherwise
 */
async function verifyOTPHelper(phone: string, otp: string, purpose: IOTP['purpose'] = 'PHONE_VERIFICATION'): Promise<boolean> {
    try {
        const otpRecord = await OTP.findOne({
            phone,
            purpose,
            verified: false,
            expiresAt: { $gt: new Date() }
        }).sort({ createdAt: -1 });

        if (!otpRecord) {
            return false;
        }

        if (otpRecord.attempts >= 5) {
            await OTP.deleteOne({ _id: otpRecord._id });
            return false;
        }

        if (otpRecord.otp !== otp) {
            otpRecord.attempts += 1;
            await otpRecord.save();
            return false;
        }

        // OTP is correct - Mark as verified
        otpRecord.verified = true;
        await otpRecord.save();

        return true;
    } catch (error) {
        console.error('[OTP] Error verifying OTP:', error);
        return false;
    }
}

/**
 * Upgrade Assisted User to Online User
 * POST /api/auth/upgrade-to-online
 * Allows staff-assisted users to set password and become online users
 */
/**
 * Reset a forgotten password, proven by an OTP sent to the account's phone.
 *
 * Registration takes a password once with no confirmation field, so a typo at
 * signup previously locked the account permanently — there was no reset path
 * anywhere in the product. Uses the PASSWORD_RESET purpose already declared on
 * the OTP model, so the code cannot be swapped for one issued to verify a phone.
 */
/**
 * Change your own password while signed in.
 *
 * Needed because staff passwords are issued rather than chosen: the account is
 * flagged mustChangePassword and the client sends them here before letting them
 * work. Requires the current password, so possession of a live session alone is
 * not enough to take an account over.
 */
export const changeOwnPassword = async (req: any, res: Response) => {
    try {
        const { currentPassword, password } = req.body;

        const user = await User.findById(req.user.id);
        if (!user || user.deletedAt) return res.status(404).json({ message: 'Account not found' });
        if (!user.password) return res.status(400).json({ message: 'No password is set on this account' });

        const matches = await bcrypt.compare(currentPassword, user.password);
        if (!matches) {
            void logSecurityEvent({
                type: 'LOGIN_FAILED',
                userId: String(user._id),
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                path: req.originalUrl,
                method: req.method,
                message: 'Password change failed - current password incorrect',
            });
            return res.status(401).json({
                error: 'WRONG_PASSWORD',
                message: 'Your current password is incorrect.',
                messageAm: 'አሁን ያለው የይለፍ ቃልዎ ትክክል አይደለም።',
            });
        }

        if (await bcrypt.compare(password, user.password)) {
            return res.status(400).json({
                message: 'Choose a password you have not used here before.',
                messageAm: 'ከዚህ በፊት ያልተጠቀሙበት የይለፍ ቃል ይምረጡ።',
            });
        }

        user.password = await bcrypt.hash(password, 10);
        user.passwordSet = true;
        user.mustChangePassword = false;
        await user.save();

        // The change ends every other session; keep this one signed in.
        issueSession(res, user);

        void logAudit({
            userId: user._id,
            userRole: user.role as any,
            action: 'PASSWORD_CHANGE',
            resource: 'User',
            resourceId: user._id,
            details: { self: true },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
        });

        res.json({ message: 'Password updated.' });
    } catch (error: any) {
        console.error('[Auth] Password change failed:', error);
        res.status(500).json({ message: 'Could not change password. Please try again.' });
    }
};

export const resetPassword = async (req: Request, res: Response) => {
    try {
        const { phone, otp, password } = req.body;
        const normalizedPhone = normalizeEthiopianPhone(phone);

        const user = await User.findOne({ phone: normalizedPhone });
        // Answer the same way whether or not the account exists, so this cannot
        // be used to discover which numbers are registered.
        const genericFailure = { message: 'Invalid or expired verification code' };

        const isOtpValid = await verifyOTPHelper(normalizedPhone, otp, 'PASSWORD_RESET');
        if (!isOtpValid || !user || user.deletedAt) {
            void logSecurityEvent({
                type: 'LOGIN_FAILED',
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                path: req.originalUrl,
                method: req.method,
                message: 'Password reset failed - invalid code',
                meta: { phone: String(phone || '') }
            });
            return res.status(400).json(genericFailure);
        }

        user.password = await bcrypt.hash(password, 10);
        user.passwordSet = true;
        user.phoneVerified = true;
        user.phoneVerifiedAt = new Date();
        await user.save();

        void logAudit({
            userId: user._id,
            userRole: user.role as any,
            action: 'PASSWORD_CHANGE',
            resource: 'User',
            resourceId: user._id,
            details: { phone: normalizedPhone },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        res.status(200).json({ message: 'Password updated. You can now sign in.' });
    } catch (error: any) {
        console.error('[Auth] Password reset failed:', error);
        res.status(500).json({ message: 'Could not reset password. Please try again.' });
    }
};

export const upgradeToOnline = async (req: Request, res: Response) => {
    try {
        const { phone, otp, password } = req.body;

        if (!phone || !otp || !password) {
            return res.status(400).json({
                message: 'Phone number, OTP code, and password are required'
            });
        }

        const normalizedPhone = normalizeEthiopianPhone(phone);

        // Find user
        const user = await User.findOne({ phone: normalizedPhone });
        if (!user) {
            return res.status(404).json({
                message: 'No account found with this phone number'
            });
        }

        // Check if already an online user
        if (!user.isAssistedUser && user.password) {
            return res.status(400).json({
                message: 'This account already has online access'
            });
        }

        // Verify OTP - Check both unverified and recently verified OTPs
        // First try to verify unverified OTP (backward compatibility)
        let isOtpValid = await verifyOTPHelper(normalizedPhone, otp);

        // If not found as unverified, check if it was recently verified (within 10 minutes)
        if (!isOtpValid) {
            const recentlyVerifiedOTP = await OTP.findOne({
                phone: normalizedPhone,
                otp,
                purpose: 'PHONE_VERIFICATION',
                verified: true,
                createdAt: { $gte: new Date(Date.now() - 10 * 60 * 1000) } // Within last 10 minutes
            });

            if (recentlyVerifiedOTP) {
                isOtpValid = true;
                console.log('[Upgrade] Using recently verified OTP');
            }
        }

        if (!isOtpValid) {
            return res.status(400).json({
                message: 'Invalid or expired verification code'
            });
        }

        // Validate password strength
        if (password.length < 4) {
            return res.status(400).json({
                message: 'Password must be at least 4 characters long'
            });
        }

        // Upgrade user to online
        user.password = await bcrypt.hash(password, 10);
        user.passwordSet = true;
        user.isAssistedUser = false;
        user.phoneVerified = true;
        user.phoneVerifiedAt = new Date();
        await user.save();

        const token = jwt.sign(
            { id: user._id.toString(), role: user.role },
            process.env.JWT_SECRET || 'default-secret-key',
            { expiresIn: '30d' }
        );

        res.status(200).json({
            message: 'Account upgraded successfully! You can now book online.',
            success: true,
            token,
            user: {
                id: user._id,
                phone: user.phone,
                firstName: user.firstName,
                fatherName: user.fatherName,
                role: user.role,
                isAssistedUser: false
            }
        });
    } catch (error: any) {
        console.error('[Upgrade] Error upgrading user:', error);
        res.status(500).json({
            message: 'Failed to upgrade account',
            error: error.message
        });
    }
};
