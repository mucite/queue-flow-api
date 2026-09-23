import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import speakeasy from 'speakeasy';
import QRCode from 'qrcode';
import User from '../models/User.js';
import { encrypt, decrypt, generateBackupCodes } from '../utils/crypto.js';
import { logSecurityEvent } from '../utils/security.js';
import { logAudit, getClientIp } from '../utils/audit.js';
import { normalizeEthiopianPhone } from '../utils/phoneUtils.js';
import { buildProviderApplicationStatus } from '../services/providerApplicationStatus.service.js';

const JWT_SECRET = process.env.JWT_SECRET!;

/**
 * Helper: Generate auth token and set cookie for successful 2FA verification
 */
const generateTokenAndSetCookie = (res: Response, user: any): string => {
    const tokenExpiry = user.role === 'ADMIN' ? '1h' : '8h';
    const token = jwt.sign(
        { id: user._id, role: user.role },
        JWT_SECRET,
        { expiresIn: tokenExpiry }
    );

    res.cookie('qf_token', token, {
        httpOnly: true,
        sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: user.role === 'ADMIN' ? 60 * 60 * 1000 : 8 * 60 * 60 * 1000,
        path: '/'
    });

    return token;
};

// In-memory store for temporary 2FA setup secrets (replace with Redis in production)
const setupSecrets = new Map<string, { secret: string, expiry: number }>();

// Clean up expired secrets every 5 minutes
setInterval(() => {
    const now = Date.now();
    Array.from(setupSecrets.entries()).forEach(([userId, data]) => {
        if (data.expiry < now) {
            setupSecrets.delete(userId);
        }
    });
}, 5 * 60 * 1000);

/**
 * Business Login - Step 1
 * Validates credentials for ADMIN, STAFF, and PROVIDER accounts
 * Determines if 2FA setup is needed
 * POST /auth/business-login
 */
export const adminLogin = async (req: Request, res: Response) => {
    try {
        const { phone, password, role } = req.body;
        const normalizedPhone = normalizeEthiopianPhone(phone);

        // Optimized: Find user with only needed fields for business login
        const user = await User.findOne({ phone: normalizedPhone }).select('_id phone password role isActive isFrozen frozenReason deletedAt twoFactorEnabled twoFactorSecret mustChangePassword');
        if (!user || user.deletedAt) {
            await logSecurityEvent({
                type: 'LOGIN_FAILED',
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                path: req.originalUrl,
                method: req.method,
                message: 'Business login failed - user not found',
                meta: { phone: String(phone || '') }
            });
            // Matches the customer login: name the actual problem. Registration
            // and /auth/request-otp already reveal which numbers exist, so
            // collapsing these two cases only misled real users.
            return res.status(401).json({
                error: 'NO_ACCOUNT',
                message: 'No account found for this phone number. Register your business, or use the customer login.',
                messageAm: 'በዚህ ስልክ ቁጥር መለያ አልተገኘም። ንግድዎን ይመዝግቡ ወይም የደንበኛ መግቢያ ይጠቀሙ።'
            });
        }

        // Verify password
        if (!user.password) {
            return res.status(401).json({
                error: 'NO_PASSWORD_SET',
                message: 'No password is set on this account. Please sign in with phone verification.',
                messageAm: 'በዚህ መለያ ላይ የይለፍ ቃል አልተቀመጠም። እባክዎ በስልክ ማረጋገጫ ይግቡ።'
            });
        }

        const match = await bcrypt.compare(password, user.password);
        if (!match) {
            await logSecurityEvent({
                type: 'LOGIN_FAILED',
                userId: String(user._id),
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                path: req.originalUrl,
                method: req.method,
                message: 'Business login failed - incorrect password',
                meta: { phone: String(phone || '') }
            });
            return res.status(401).json({
                error: 'WRONG_PASSWORD',
                message: 'Incorrect password. Please try again or reset it.',
                messageAm: 'የተሳሳተ የይለፍ ቃል። እባክዎ ዳግም ይሞክሩ ወይም ያስተካክሉት።'
            });
        }

        // Verify role matches
        if (role) {
            const normalizedRole = String(role).toUpperCase();
            if (!['ADMIN', 'STAFF', 'PROVIDER'].includes(normalizedRole)) {
                return res.status(400).json({ message: 'Invalid role' });
            }
            if (user.role !== normalizedRole) {
                return res.status(403).json({ message: 'Incorrect account role' });
            }
        }

        // Only allow business accounts (privileged roles)
        if (!['ADMIN', 'STAFF', 'PROVIDER'].includes(user.role)) {
            return res.status(403).json({
                message: 'This account is not authorized for business login. Please use customer login.'
            });
        }

        // Declined and pending are separate answers, and both are given only
        // once the password has been verified. This path had no frozen check at
        // all, so a declined provider was told their application was still
        // pending — on the very page providers are sent to.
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

        if (user.isActive === false) {
            if (user.role === 'PROVIDER') {
                return res.status(403).json({
                    error: 'PROVIDER_PENDING',
                    message: 'Your provider registration is pending admin approval. You will be notified once approved.',
                    providerStatus: await buildProviderApplicationStatus(String(user._id), 'PENDING')
                });
            }
            return res.status(403).json({ message: 'Account deactivated. Contact administrator.' });
        }

        // Generate temporary token (5-minute expiry)
        const tempToken = jwt.sign(
            {
                id: user._id,
                userId: user._id,
                phone: user.phone,
                role: user.role,
                type: 'temp'
            },
            JWT_SECRET,
            { expiresIn: '5m' }
        );

        void logAudit({
            userId: user._id,
            userRole: user.role as any,
            action: 'BUSINESS_LOGIN_INITIATED',
            resource: 'User',
            resourceId: user._id,
            details: { phone: normalizedPhone, role: user.role, requires2FA: true },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        // Staff sign in without 2FA. They work a counter, often on a shared
        // device, and hold far less than a provider or admin — every action they
        // can take is scoped to services their provider assigned them. Requiring
        // an authenticator app there buys little and reliably ends in a shared
        // phone or a locked-out shift.
        if (user.role === 'STAFF' && !(user.twoFactorEnabled && user.twoFactorSecret)) {
            const token = generateTokenAndSetCookie(res, user);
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
            return res.json({
                token,
                role: user.role,
                // Set when the password was issued rather than chosen — the
                // client sends them to change it before anything else.
                mustChangePassword: !!user.mustChangePassword,
            });
        }

        // Check if 2FA is set up
        if (user.twoFactorEnabled && user.twoFactorSecret) {
            // User has 2FA - require TOTP verification
            return res.json({
                requires2FA: true,
                requiresTOTP: true,
                tempToken,
                role: user.role
            });
        } else {
            // User needs to set up 2FA
            return res.json({
                requires2FA: true,
                needs2FASetup: true,
                needsSetup: true,
                tempToken,
                role: user.role
            });
        }
    } catch (error: any) {
        console.error('Business login error:', error);
        return res.status(500).json({ message: 'Login failed. Please try again.' });
    }
};

/**
 * Setup 2FA - Step 2 (First-time only)
 * Generates QR code and secret for authenticator app
 * POST /auth/setup-2fa
 */
export const setup2FA = async (req: Request, res: Response) => {
    try {
        const { tempToken } = req.body;

        if (!tempToken) {
            return res.status(400).json({ message: 'Temporary token is required' });
        }

        // Verify temp token
        let decoded: any;
        try {
            decoded = jwt.verify(tempToken, JWT_SECRET) as any;
        } catch (jwtError: any) {
            console.error('JWT verification failed:', jwtError.message);
            return res.status(401).json({ message: 'Invalid or expired token. Please login again.' });
        }

        if (decoded.type !== 'temp') {
            return res.status(401).json({ message: 'Invalid token type' });
        }

        // Optimized: Select only needed fields
        const user = await User.findById(decoded.userId || decoded.id).select('_id phone role');
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        // Reuse a pending secret rather than minting a new one per call. The
        // setup page can ask twice (a re-render, a remount), and each call used
        // to overwrite the stored secret, so the QR code on screen and the
        // secret the code is checked against could differ and no code would
        // ever verify.
        const pending = setupSecrets.get(String(user._id));
        const base32 = pending && pending.expiry > Date.now()
            ? pending.secret
            : speakeasy.generateSecret({ length: 32 }).base32;
        const otpauthUrl = speakeasy.otpauthURL({
            secret: base32,
            encoding: 'base32',
            // Same URL generateSecret produced before: encoded label, no issuer
            label: encodeURIComponent(`Tera (${user.phone})`),
        });
        const secret = { base32, otpauth_url: otpauthUrl };

        // Generate QR code as data URL
        let qrCodeUrl: string;
        try {
            qrCodeUrl = await QRCode.toDataURL(secret.otpauth_url);
        } catch (qrError: any) {
            console.error('QR code generation failed:', qrError);
            return res.status(500).json({
                message: 'Failed to generate QR code',
                details: qrError.message
            });
        }

        // Store secret temporarily (5 minutes expiry)
        setupSecrets.set(String(user._id), {
            secret: secret.base32!,
            expiry: Date.now() + 5 * 60 * 1000
        });

        void logAudit({
            userId: user._id,
            userRole: user.role as any,
            action: '2FA_SETUP_INITIATED',
            resource: 'User',
            resourceId: user._id,
            details: { phone: user.phone },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        return res.json({
            qrCodeUrl,
            secret: secret.base32,
            otpauthUrl: secret.otpauth_url
        });
    } catch (error: any) {
        console.error('Setup 2FA error:', error);
        return res.status(500).json({
            message: 'Failed to generate QR code. Please try again.',
            error: process.env.NODE_ENV === 'development' ? error.message : undefined
        });
    }
};

/**
 * Verify 2FA Setup - Step 3 (First-time only)
 * Verifies TOTP code during initial setup and enables 2FA
 * POST /auth/verify-2fa-setup
 */
export const verify2FASetup = async (req: Request, res: Response) => {
    try {
        const { tempToken, code } = req.body;

        // Verify temp token
        const decoded = jwt.verify(tempToken, JWT_SECRET) as any;
        if (decoded.type !== 'temp') {
            return res.status(401).json({ message: 'Invalid token' });
        }

        // Optimized: Select only needed fields
        const user = await User.findById(decoded.userId || decoded.id).select('_id phone role');
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        // Retrieve temporary secret
        const setupData = setupSecrets.get(String(user._id));
        if (!setupData) {
            return res.status(400).json({
                message: 'Setup session expired. Please start setup again from login.'
            });
        }

        // Check if expired
        if (setupData.expiry < Date.now()) {
            setupSecrets.delete(String(user._id));
            return res.status(400).json({
                message: 'Setup session expired. Please start setup again from login.'
            });
        }

        // Verify TOTP code
        const isValid = speakeasy.totp.verify({
            secret: setupData.secret,
            encoding: 'base32',
            token: code,
            window: 6 // Allow ±3 minutes drift for setup
        });

        if (!isValid) {
            await logSecurityEvent({
                type: '2FA_SETUP_FAILED',
                userId: String(user._id),
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                path: req.originalUrl,
                method: req.method,
                message: '2FA setup verification failed',
                meta: { phone: user.phone }
            });
            return res.status(400).json({
                message: 'Invalid verification code. Please try again.'
            });
        }

        user.twoFactorSecret = encrypt(setupData.secret);
        user.twoFactorEnabled = true;
        user.twoFactorBackupCodes = []; // No backup codes

        await user.save();

        // Clear temporary secret
        setupSecrets.delete(String(user._id));

        // Generate token and set cookie
        const token = generateTokenAndSetCookie(res, user);

        void logAudit({
            userId: user._id,
            userRole: user.role as any,
            action: '2FA_ENABLED',
            resource: 'User',
            resourceId: user._id,
            details: { phone: user.phone, role: user.role },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        return res.json({
            token,
            role: user.role,
            user: {
                id: user._id,
                phone: user.phone,
                role: user.role,
                firstName: user.firstName
            }
        });
    } catch (error: any) {
        console.error('Verify 2FA setup error:', error);
        return res.status(500).json({ message: 'Verification failed' });
    }
};

/**
 * Verify TOTP - Regular Login
 * Verifies TOTP code during regular login (after password auth)
 * POST /auth/verify-totp
 */
export const verifyTOTP = async (req: Request, res: Response) => {
    try {
        const { tempToken, code } = req.body;

        // Verify temp token
        const decoded = jwt.verify(tempToken, JWT_SECRET) as any;
        if (decoded.type !== 'temp') {
            return res.status(401).json({ message: 'Invalid token' });
        }

        // Optimized: Select only needed fields for TOTP verification
        const user = await User.findById(decoded.userId || decoded.id).select('_id phone role twoFactorEnabled twoFactorSecret');
        if (!user || !user.twoFactorEnabled || !user.twoFactorSecret) {
            return res.status(400).json({ message: 'Invalid request' });
        }

        // Decrypt secret
        const secret = decrypt(user.twoFactorSecret);

        // Verify TOTP code
        const isValid = speakeasy.totp.verify({
            secret,
            encoding: 'base32',
            token: code,
            window: 4 // Allow ±2 minutes drift for login
        });

        if (!isValid) {
            await logSecurityEvent({
                type: '2FA_LOGIN_FAILED',
                userId: String(user._id),
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                path: req.originalUrl,
                method: req.method,
                message: '2FA verification failed',
                meta: { phone: user.phone }
            });
            return res.status(400).json({
                message: 'Invalid authentication code'
            });
        }

        const token = generateTokenAndSetCookie(res, user);

        void logAudit({
            userId: user._id,
            userRole: user.role as any,
            action: 'LOGIN_WITH_2FA',
            resource: 'User',
            resourceId: user._id,
            details: { phone: user.phone, role: user.role },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        return res.json({
            token,
            role: user.role,
            user: {
                id: user._id,
                phone: user.phone,
                role: user.role,
                firstName: user.firstName
            }
        });
    } catch (error: any) {
        console.error('Verify TOTP error:', error);
        return res.status(500).json({ message: 'Verification failed' });
    }
};

/**
 * Use Backup Code (Optional - for account recovery)
 * POST /auth/use-backup-code
 */
export const useBackupCode = async (req: Request, res: Response) => {
    try {
        const { tempToken, backupCode } = req.body;

        // Verify temp token
        const decoded = jwt.verify(tempToken, JWT_SECRET) as any;
        if (decoded.type !== 'temp') {
            return res.status(401).json({ message: 'Invalid token' });
        }

        const user = await User.findById(decoded.userId || decoded.id);
        if (!user || !user.twoFactorBackupCodes?.length) {
            return res.status(400).json({ message: 'No backup codes available' });
        }

        // Check if any backup code matches
        let matchIndex = -1;
        for (let i = 0; i < user.twoFactorBackupCodes.length; i++) {
            const match = await bcrypt.compare(backupCode, user.twoFactorBackupCodes[i]);
            if (match) {
                matchIndex = i;
                break;
            }
        }

        if (matchIndex === -1) {
            await logSecurityEvent({
                type: 'BACKUP_CODE_FAILED',
                userId: String(user._id),
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                path: req.originalUrl,
                method: req.method,
                message: 'Invalid backup code used',
                meta: { phone: user.phone }
            });
            return res.status(400).json({ message: 'Invalid backup code' });
        }

        // Remove used backup code
        user.twoFactorBackupCodes.splice(matchIndex, 1);
        await user.save();

        // Generate full auth token (short session with backup code)
        const token = jwt.sign(
            { id: user._id, role: user.role },
            JWT_SECRET,
            { expiresIn: '1h' }
        );

        res.cookie('qf_token', token, {
            httpOnly: true,
            sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
            secure: process.env.NODE_ENV === 'production',
            maxAge: 60 * 60 * 1000, // 1 hour
            path: '/'
        });

        void logAudit({
            userId: user._id,
            userRole: user.role as any,
            action: 'LOGIN_WITH_BACKUP_CODE',
            resource: 'User',
            resourceId: user._id,
            details: { phone: user.phone, remainingCodes: user.twoFactorBackupCodes.length },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        return res.json({
            token,
            role: user.role,
            user: {
                id: user._id,
                phone: user.phone,
                role: user.role,
                firstName: user.firstName
            },
            remainingBackupCodes: user.twoFactorBackupCodes.length,
            warning: 'Please set up a new authenticator app immediately'
        });
    } catch (error: any) {
        console.error('Backup code error:', error);
        return res.status(500).json({ message: 'Verification failed' });
    }
};

/**
 * Admin Reset 2FA (ADMIN ONLY)
 * Resets 2FA for a user who is completely locked out
 * POST /auth/admin/reset-2fa
 */
export const adminReset2FA = async (req: Request, res: Response) => {
    try {
        const { userId } = req.body;
        const adminUser = (req as any).user;

        // Verify admin role
        if (!adminUser || adminUser.role !== 'ADMIN') {
            return res.status(403).json({ message: 'Admin access required' });
        }

        // Find target user
        const targetUser = await User.findById(userId);
        if (!targetUser) {
            return res.status(404).json({ message: 'User not found' });
        }

        // Don't allow resetting 2FA for another ADMIN (security measure)
        if (targetUser.role === 'ADMIN') {
            return res.status(403).json({
                message: 'Cannot reset 2FA for admin accounts. Contact system administrator.'
            });
        }

        // Reset 2FA settings
        targetUser.twoFactorSecret = undefined;
        targetUser.twoFactorEnabled = false;
        targetUser.twoFactorBackupCodes = [];
        await targetUser.save();

        // Log audit trail
        void logAudit({
            userId: adminUser.id,
            userRole: 'ADMIN',
            action: '2FA_RESET_BY_ADMIN',
            resource: 'User',
            resourceId: targetUser._id,
            details: {
                targetUserPhone: targetUser.phone,
                targetUserRole: targetUser.role,
                adminPhone: adminUser.phone,
                reason: 'Admin reset - user locked out'
            },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        await logSecurityEvent({
            type: '2FA_RESET',
            userId: String(targetUser._id),
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
            path: req.originalUrl,
            method: req.method,
            message: '2FA reset by admin',
            meta: {
                adminId: String(adminUser.id),
                targetPhone: targetUser.phone
            }
        });

        return res.json({
            message: '2FA has been reset successfully',
            user: {
                id: targetUser._id,
                phone: targetUser.phone,
                role: targetUser.role,
                firstName: targetUser.firstName,
                twoFactorEnabled: false
            },
            note: 'User will be required to set up 2FA again on next login'
        });
    } catch (error: any) {
        console.error('Admin reset 2FA error:', error);
        return res.status(500).json({ message: 'Failed to reset 2FA' });
    }
};