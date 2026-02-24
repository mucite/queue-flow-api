import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import OTP from '../models/OTP.js';
import { verifyInitData, sendTelegramMessage } from '../services/telegram.service.js';
import { generateOTP, sendOTP } from '../services/sms.service.js';
import { normalizeEthiopianPhone } from '../utils/phoneUtils.js';
import { initializeBookingPayment } from './payment.controller.js';
import { CHAPA_RETURN_URL_TELEGRAM } from '../config/env.js';

const JWT_SECRET = process.env.JWT_SECRET!;

/**
 * POST /api/telegram/auth
 * Authenticate via Telegram WebApp initData.
 * Returns JWT if telegramId is already linked, otherwise returns requiresPhone.
 */
export const telegramAuth = async (req: Request, res: Response) => {
    try {
        const { initData } = req.body;
        if (!initData || typeof initData !== 'string') {
            return res.status(400).json({ message: 'initData is required' });
        }

        const { valid, data } = verifyInitData(initData);
        if (!valid) {
            return res.status(401).json({ message: 'Invalid Telegram initData signature' });
        }

        // Parse user object from initData
        let telegramUser: { id: number; first_name?: string; last_name?: string; username?: string } | null = null;
        try {
            telegramUser = JSON.parse(data.user || 'null');
        } catch {
            return res.status(400).json({ message: 'Failed to parse Telegram user data' });
        }

        if (!telegramUser?.id) {
            return res.status(400).json({ message: 'Telegram user ID missing from initData' });
        }

        const telegramId = String(telegramUser.id);

        // Check if this Telegram ID is already linked — issue token immediately, no age check needed
        const user = await User.findOne({ telegramId });
        if (user) {
            const token = jwt.sign({ id: user._id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
            return res.status(200).json({ token, role: user.role });
        }

        // New user — validate auth_date freshness before prompting for phone (24h window)
        const authDate = parseInt(data.auth_date || '0', 10);
        if (Date.now() / 1000 - authDate > 86400) {
            return res.status(401).json({ message: 'Telegram session expired. Please reopen the app in Telegram.' });
        }

        // Not linked yet — prompt for phone
        return res.status(200).json({
            requiresPhone: true,
            telegramId,
            firstName: telegramUser.first_name || '',
        });
    } catch (error: any) {
        console.error('[TelegramAuth] Error:', error.message);
        return res.status(500).json({ message: 'Internal server error' });
    }
};

/**
 * POST /api/telegram/request-otp
 * Request an OTP for phone linking. Works for both new and existing users.
 */
export const telegramRequestOTP = async (req: Request, res: Response) => {
    try {
        const { phone, telegramId } = req.body;
        if (!phone || typeof phone !== 'string') {
            return res.status(400).json({ message: 'Phone number is required' });
        }

        const normalizedPhone = normalizeEthiopianPhone(phone);
        if (!/^(09|07)\d{8}$/.test(normalizedPhone)) {
            return res.status(400).json({ message: 'Phone number must start with 09 or 07 and be 10 digits long' });
        }

        const purpose = 'PHONE_VERIFICATION';

        // Check for existing valid OTP (reuse if not expired)
        const existingOTP = await OTP.findOne({
            phone: normalizedPhone,
            purpose,
            verified: false,
            expiresAt: { $gt: new Date() }
        }).sort({ createdAt: -1 });

        let otpCode: string;
        let expiresAt: Date;

        if (existingOTP) {
            otpCode = existingOTP.otp;
            expiresAt = existingOTP.expiresAt;
        } else {
            // Rate limiting: max 3 new OTP requests per phone per hour
            const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
            const recentOTPs = await OTP.countDocuments({
                phone: normalizedPhone,
                createdAt: { $gte: oneHourAgo }
            });

            if (recentOTPs >= 3) {
                return res.status(429).json({
                    message: 'Too many verification requests. Please try again later.',
                    retryAfter: 3600
                });
            }

            otpCode = generateOTP();
            expiresAt = new Date(Date.now() + 5 * 60 * 1000);

            await OTP.deleteMany({ phone: normalizedPhone, purpose, verified: false });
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

        const smsSent = await sendOTP(normalizedPhone, otpCode);

        // Fallback: send OTP via Telegram message if SMS failed and telegramId is provided.
        // Mini App users have always started the bot, so their chat_id == telegramId.
        let tgSent = false;
        if (!smsSent && telegramId) {
            const tgText = `🔑 <b>Tera Verification Code</b>\n\nYour code: <code>${otpCode}</code>\n\nValid for 5 minutes. Don't share this code.\n\nየማረጋገጫ ኮድዎ: <code>${otpCode}</code>`;
            tgSent = await sendTelegramMessage(String(telegramId), tgText, 'HTML');
        }

        await OTP.findOneAndUpdate(
            { phone: normalizedPhone, otp: otpCode, purpose, verified: false },
            {
                smsSent: smsSent || tgSent,
                smsFailureReason: (smsSent || tgSent) ? undefined : 'All delivery channels failed'
            }
        );

        if (!smsSent && !tgSent) {
            return res.status(503).json({ message: 'Failed to send verification code. Please try again later.' });
        }

        const timeRemaining = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
        const channel = smsSent ? 'sms' : 'telegram';

        return res.status(200).json({
            message: `Verification code sent${tgSent && !smsSent ? ' via Telegram' : ''}. Valid for 5 minutes.`,
            expiresIn: timeRemaining,
            phone: normalizedPhone.replace(/(\d{2})(\d{4})(\d{4})/, '$1****$3'),
            channel
        });
    } catch (error: any) {
        console.error('[TelegramRequestOTP] Error:', error.message);
        return res.status(500).json({ message: 'Internal server error' });
    }
};

/**
 * POST /api/telegram/link
 * Verify OTP and link Telegram ID to user account (creating one if needed).
 */
export const telegramLink = async (req: Request, res: Response) => {
    try {
        const { phone, otp, telegramId, firstName, fatherName, password } = req.body;

        if (!phone || !otp || !telegramId) {
            return res.status(400).json({ message: 'phone, otp, and telegramId are required' });
        }

        const normalizedPhone = normalizeEthiopianPhone(phone);
        if (!/^(09|07)\d{8}$/.test(normalizedPhone)) {
            return res.status(400).json({ message: 'Invalid phone number format' });
        }

        const purpose = 'PHONE_VERIFICATION';

        // Verify OTP
        const otpRecord = await OTP.findOne({
            phone: normalizedPhone,
            purpose,
            verified: false,
            expiresAt: { $gt: new Date() }
        }).sort({ createdAt: -1 });

        if (!otpRecord) {
            return res.status(400).json({ message: 'OTP expired or not found. Please request a new one.' });
        }

        if (otpRecord.attempts >= 5) {
            return res.status(429).json({ message: 'Too many failed attempts. Please request a new OTP.' });
        }

        if (otpRecord.otp !== otp) {
            await OTP.findByIdAndUpdate(otpRecord._id, { $inc: { attempts: 1 } });
            const attemptsLeft = 4 - otpRecord.attempts;
            return res.status(400).json({
                message: `Invalid OTP. ${attemptsLeft > 0 ? `${attemptsLeft} attempts remaining.` : 'No attempts remaining.'}`
            });
        }

        // Mark OTP as verified
        await OTP.findByIdAndUpdate(otpRecord._id, { verified: true });

        // Find existing user by phone or create a new one
        let user = await User.findOne({ phone: normalizedPhone });

        if (!user) {
            // New user — require name + password
            if (!firstName || !fatherName) {
                return res.status(200).json({
                    requiresName: true,
                    message: 'Please provide your name and password to create an account.'
                });
            }

            // Validate password: 8-72 chars, at least one uppercase, one lowercase, one digit
            if (!password || typeof password !== 'string') {
                return res.status(400).json({ message: 'Password is required.' });
            }
            if (password.length < 8) {
                return res.status(400).json({ message: 'Password must be at least 8 characters.' });
            }
            if (!/[A-Z]/.test(password)) {
                return res.status(400).json({ message: 'Password must contain at least one uppercase letter.' });
            }
            if (!/[a-z]/.test(password)) {
                return res.status(400).json({ message: 'Password must contain at least one lowercase letter.' });
            }
            if (!/\d/.test(password)) {
                return res.status(400).json({ message: 'Password must contain at least one number.' });
            }

            const hashedPassword = await bcrypt.hash(password, 10);

            user = await User.create({
                phone: normalizedPhone,
                firstName: String(firstName).toUpperCase(),
                fatherName: String(fatherName).toUpperCase(),
                grandfatherName: '',
                password: hashedPassword,
                role: 'CUSTOMER',
                phoneVerified: true,
                phoneVerifiedAt: new Date(),
                verificationStatus: 'PHONE_ONLY',
                telegramId: String(telegramId),
                telegramChatId: String(telegramId),
                telegramLinkedAt: new Date(),
            });
        } else {
            // Existing user — link Telegram
            user.telegramId = String(telegramId);
            user.telegramChatId = String(telegramId);
            user.telegramLinkedAt = new Date();
            if (!user.phoneVerified) {
                user.phoneVerified = true;
                user.phoneVerifiedAt = new Date();
                user.verificationStatus = 'PHONE_ONLY';
            }
            await user.save();
        }

        const token = jwt.sign({ id: user._id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });

        return res.status(200).json({ token, role: user.role });
    } catch (error: any) {
        if (error?.code === 11000 && error?.keyPattern?.telegramId) {
            return res.status(409).json({ message: 'This Telegram account is already linked to another user.' });
        }
        console.error('[TelegramLink] Error:', error.message);
        return res.status(500).json({ message: 'Internal server error' });
    }
};

/**
 * POST /api/telegram/book
 * Wraps initializeBookingPayment with a Telegram-specific Chapa return URL
 * so Chapa redirects to /tg/payment-success instead of the web app's /payment-success.
 */
export const telegramBook = (req: Request, res: Response) => {
    (req as any).body._telegramReturnUrl = CHAPA_RETURN_URL_TELEGRAM;
    return initializeBookingPayment(req as any, res);
};

/**
 * POST /api/telegram/webhook
 * Handles incoming Telegram Bot API webhook events.
 * Always returns 200 immediately to acknowledge receipt.
 */
export const telegramWebhook = async (req: Request, res: Response) => {
    const secretToken = req.headers['x-telegram-bot-api-secret-token'];
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;

    if (expectedSecret && secretToken !== expectedSecret) {
        return res.status(403).json({ message: 'Forbidden' });
    }

    const update = req.body;

    // Handle /start command
    const message = update?.message;
    if (message?.text?.startsWith('/start')) {
        console.log(`[Telegram Webhook] /start from chat ${message.chat?.id}, user ${message.from?.id}`);
    }

    // Always acknowledge immediately
    return res.status(200).json({ ok: true });
};