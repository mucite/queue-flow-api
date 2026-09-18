import { Request, Response } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import OTP from '../models/OTP.js';
import { verifyInitData, verifyContactResponse, sendTelegramMessage } from '../services/telegram.service.js';
import { generateOTP, sendOTP } from '../services/sms.service.js';
import { normalizeEthiopianPhone } from '../utils/phoneUtils.js';
import { createAppointment } from './appointment.controller.js';
import Service from '../models/Service.js';
import { canUseTelegramMiniApp } from '../services/subscription.service.js';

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
        const user = await User.findOne({ telegramId }).select('_id role isActive deletedAt').lean();
        if (user) {
            if ((user as any).role !== 'CUSTOMER') {
                return res.status(403).json({ message: 'Telegram access is only available for customer accounts.' });
            }
            const token = jwt.sign({ id: (user as any)._id, role: (user as any).role }, JWT_SECRET, { expiresIn: '7d' });
            return res.status(200).json({ token, role: (user as any).role });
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
 * POST /api/telegram/link-contact
 *
 * Link an account from a phone number the user shared through Telegram's own
 * native prompt, with no SMS in the loop.
 *
 * The old path — type the number, wait for an OTP, retype six digits, then pick
 * a password — asked five things of someone whose identity Telegram had already
 * established, and cost an SMS for every signup. Telegram signs the shared
 * contact, so the number arrives already proven; an OTP would only prove the
 * same fact a second time.
 *
 * The password goes with it. A Telegram account is reached through Telegram,
 * and anyone who later wants to sign in on the web sets one through the usual
 * reset, which is OTP-backed anyway. A four-character password nobody chose
 * deliberately was worth less than no password at all.
 */
export const telegramLinkContact = async (req: Request, res: Response) => {
    try {
        const { initData, contact, forceRelink = false } = req.body;

        if (!initData || typeof initData !== 'string' || !contact || typeof contact !== 'string') {
            return res.status(400).json({ message: 'initData and contact are required' });
        }

        // The session first: initData says who is calling.
        const { valid, data } = verifyInitData(initData);
        if (!valid) {
            return res.status(401).json({ message: 'Invalid Telegram initData signature' });
        }

        let telegramUser: { id?: number; first_name?: string; last_name?: string } | null = null;
        try {
            telegramUser = JSON.parse(data.user || 'null');
        } catch {
            return res.status(400).json({ message: 'Failed to parse Telegram user data' });
        }
        if (!telegramUser?.id) {
            return res.status(400).json({ message: 'Telegram user ID missing from initData' });
        }
        const telegramId = String(telegramUser.id);

        // Then the contact, pinned to that same Telegram user. Telegram signs
        // that a contact is genuine, not that it belongs to whoever is calling.
        const verified = verifyContactResponse(contact, telegramId);
        if (!verified.valid || !verified.contact) {
            const message = verified.reason === 'mismatch'
                ? 'That contact belongs to a different Telegram account.'
                : verified.reason === 'stale'
                    ? 'That request expired. Please share your number again.'
                    : 'Could not verify the shared contact.';
            return res.status(401).json({ message });
        }

        const normalizedPhone = normalizeEthiopianPhone(verified.contact.phoneNumber);
        if (!normalizedPhone || normalizedPhone.length !== 10) {
            return res.status(400).json({
                message: 'That number is not an Ethiopian mobile number.',
                messageAm: 'ያ ቁጥር የኢትዮጵያ ስልክ ቁጥር አይደለም።',
            });
        }

        let user = await User.findOne({ phone: normalizedPhone });

        if (!user) {
            const first = (verified.contact.firstName || telegramUser.first_name || '').trim();
            const last = (verified.contact.lastName || telegramUser.last_name || '').trim();

            // Telegram names are free text and often carry no father's name. The
            // account is created regardless and the app asks for what is
            // missing — a blocked signup is worse than a blank field on a record
            // its owner can edit.
            user = await User.create({
                firstName: (first || 'CUSTOMER').toUpperCase(),
                fatherName: last.toUpperCase(),
                grandfatherName: '',
                phone: normalizedPhone,
                // Unguessable and never shown: Telegram is the way in, and the
                // web reset sets a real one if its owner ever wants it.
                password: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10),
                // Random bytes, so the owner has no password to sign in with on
                // the web. The login flow reads this and offers to set one.
                passwordSet: false,
                role: 'CUSTOMER',
                telegramId,
                phoneVerified: true,
                phoneVerifiedAt: new Date(),
                isActive: true,
            });
        } else {
            if (user.deletedAt) {
                return res.status(403).json({ message: 'This account is no longer active.' });
            }
            if (user.role !== 'CUSTOMER') {
                return res.status(403).json({ message: 'Telegram access is only available for customer accounts.' });
            }
            if (user.telegramId && user.telegramId !== telegramId && !forceRelink) {
                return res.status(409).json({
                    message: 'This phone number is already linked to a different Telegram account.',
                    canRelink: true,
                });
            }

            user.telegramId = telegramId;
            if (!user.phoneVerified) {
                user.phoneVerified = true;
                user.phoneVerifiedAt = new Date();
            }
            await user.save();
        }

        const token = jwt.sign({ id: user._id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
        return res.status(200).json({
            token,
            role: user.role,
            // The client asks for a father's name only when one is missing.
            needsProfile: !user.fatherName,
        });
    } catch (error: any) {
        console.error('[Telegram] link-contact error:', error.message);
        return res.status(500).json({ message: 'Could not link your Telegram account.' });
    }
};

/**
 * POST /api/telegram/request-otp
 * Request an OTP for phone linking. Works for both new and existing users.
 */
export const telegramRequestOTP = async (req: Request, res: Response) => {
    try {
        const { phone, telegramId, lang = 'am' } = req.body;
        if (!phone || typeof phone !== 'string') {
            return res.status(400).json({ message: 'Phone number is required' });
        }

        const normalizedPhone = normalizeEthiopianPhone(phone);
        if (!/^(09|07)\d{8}$/.test(normalizedPhone)) {
            return res.status(400).json({ message: 'Phone number must start with 09 or 07 and be 10 digits long' });
        }

        const purpose = 'PHONE_VERIFICATION';
        const resolvedLang: 'am' | 'en' = lang === 'en' ? 'en' : 'am';

        // Parallel: role check + existing OTP check
        const [existingUser, existingOTP] = await Promise.all([
            User.findOne({ phone: normalizedPhone }).select('role deletedAt').lean(),
            OTP.findOne({ phone: normalizedPhone, purpose, verified: false, expiresAt: { $gt: new Date() } })
                .sort({ createdAt: -1 }).lean()
        ]);

        // Block non-customer accounts from using Telegram
        if (existingUser && (existingUser as any).role !== 'CUSTOMER') {
            return res.status(403).json({ message: 'Telegram access is only available for customer accounts.' });
        }

        let otpCode: string;
        let expiresAt: Date;

        if (existingOTP) {
            otpCode = existingOTP.otp;
            expiresAt = existingOTP.expiresAt;
        } else {
            otpCode = generateOTP();
            expiresAt = new Date(Date.now() + 5 * 60 * 1000);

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

        // Respond immediately — OTP is in DB, SMS delivery is fire-and-forget
        const timeRemaining = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));

        res.status(200).json({
            message: 'Verification code sent via SMS. Valid for 5 minutes.',
            expiresIn: timeRemaining,
            phone: normalizedPhone.replace(/(\d{2})(\d{4})(\d{4})/, '$1****$3'),
            channel: 'sms'
        });

        // Fire-and-forget: SMS send + OTP status update
        void (async () => {
            try {
                const smsSent = await sendOTP(normalizedPhone, otpCode, resolvedLang);
                await OTP.findOneAndUpdate(
                    { phone: normalizedPhone, otp: otpCode, purpose, verified: false },
                    { smsSent, smsFailureReason: smsSent ? undefined : 'SMS delivery failed' }
                );
                if (!smsSent) {
                    console.error('[TelegramRequestOTP] SMS failed for', normalizedPhone);
                }
            } catch (err: any) {
                console.error('[TelegramRequestOTP] Post-response error:', err.message);
            }
        })();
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
        const { phone, otp, telegramId, firstName, fatherName, password, lang = 'am', forceRelink = false } = req.body;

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

        // Find existing user by phone or create a new one
        let user = await User.findOne({ phone: normalizedPhone });

        // Block non-customer accounts from linking Telegram
        if (user && user.role !== 'CUSTOMER') {
            return res.status(403).json({ message: 'Telegram access is only available for customer accounts.' });
        }

        if (!user) {
            // New user — a name is still worth asking for, since Telegram does
            // not reliably carry a father's name.
            if (!firstName || !fatherName) {
                return res.status(200).json({
                    requiresName: true,
                    message: 'Please provide your name to create an account.'
                });
            }

            // A password is optional here, as it is on the contact path: this
            // account is reached through Telegram, and anyone who later wants to
            // sign in on the web sets one through the OTP-backed reset. Asking
            // for a four-character password at signup bought nothing and cost a
            // screen.
            const chosePassword = Boolean(password && typeof password === 'string' && password.length >= 4);
            const hashedPassword = chosePassword
                ? await bcrypt.hash(password, 10)
                : await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);

            user = await User.create({
                phone: normalizedPhone,
                firstName: String(firstName).toUpperCase(),
                fatherName: String(fatherName).toUpperCase(),
                grandfatherName: '',
                password: hashedPassword,
                passwordSet: chosePassword,
                role: 'CUSTOMER',
                phoneVerified: true,
                phoneVerifiedAt: new Date(),
                verificationStatus: 'PHONE_ONLY',
                telegramId: String(telegramId),
                telegramChatId: String(telegramId),
                telegramLinkedAt: new Date(),
                preferredLanguage: ['am', 'en'].includes(lang) ? lang : 'am',
            });
        } else {
            // Existing user — block if already linked to a DIFFERENT Telegram account
            if (user.telegramId && user.telegramId !== String(telegramId)) {
                if (!forceRelink) {
                    return res.status(409).json({
                        message: 'This phone number is already linked to a different Telegram account.',
                        canRelink: true  // Signals the frontend to offer a re-link option
                    });
                }
                // forceRelink=true: intentional device change — OTP proved phone ownership above
                // Old Telegram ID is revoked; the new one takes over
            }
            // Link, re-confirm, or intentionally re-link to new Telegram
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

        // Mark OTP as verified only after user is successfully created/linked
        await OTP.findByIdAndUpdate(otpRecord._id, { verified: true });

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
 * Direct booking from Telegram Mini App — no customer payment.
 * Rejects if the service provider's tier does not include Telegram Mini App.
 */
export const telegramBook = async (req: Request, res: Response) => {
    try {
        const { serviceId } = req.body;
        if (!serviceId) return res.status(400).json({ message: 'serviceId is required' });
        const svc = await Service.findById(serviceId).select('providerUserId').lean();
        if (!svc?.providerUserId) return res.status(404).json({ message: 'Service not found' });
        const allowed = await canUseTelegramMiniApp(String(svc.providerUserId));
        if (!allowed) {
            return res.status(403).json({
                error: 'TIER_FEATURE_UNAVAILABLE',
                message: 'This business is on a plan that does not include Telegram booking. Please book via the web app.',
            });
        }
    } catch (err: any) {
        console.error('[telegramBook] tier check error:', err.message);
        return res.status(500).json({ message: 'Internal server error' });
    }
    return createAppointment(req as any, res);
};

/**
 * POST /api/telegram/unlink
 * Remove Telegram linkage from the authenticated user's account.
 * Requires a valid JWT (user must be logged in via web or existing Telegram session).
 */
export const telegramUnlink = async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user?.id;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });

        const user = await User.findByIdAndUpdate(
            userId,
            { $unset: { telegramId: '', telegramChatId: '', telegramLinkedAt: '' } },
            { returnDocument: 'after' }
        ).select('firstName role telegramId');

        if (!user) return res.status(404).json({ message: 'User not found' });

        return res.status(200).json({ message: 'Telegram unlinked successfully. You can now re-link from any Telegram account.' });
    } catch (error: any) {
        console.error('[TelegramUnlink] Error:', error.message);
        return res.status(500).json({ message: 'Internal server error' });
    }
};

const BOT_USERNAME = (process.env.TELEGRAM_BOT_USERNAME || 'teraye_newe_bot').replace(/^@/, '');

/** A link code is worth minutes, not hours — it is pasted straight away. */
const LINK_CODE_TTL_MS = 15 * 60 * 1000;

const hashLinkCode = (code: string) => crypto.createHash('sha256').update(code).digest('hex');

/**
 * POST /api/telegram/provider/link-code
 *
 * Providers work on the web, not inside the Mini App, so the customer OTP link
 * flow does not reach them — and without a linked chat every approval and
 * decline notice has to go by paid SMS. This mints a one-time code and returns
 * the bot deep link carrying it; the webhook below completes the link when the
 * provider taps Start, which is what proves they own that chat.
 */
export const telegramProviderLinkCode = async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user?.id;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });

        const user = await User.findById(userId).select('_id telegramChatId').lean();
        if (!user) return res.status(404).json({ message: 'User not found' });

        if ((user as any).telegramChatId) {
            return res.status(409).json({
                message: 'Telegram is already linked to this account. Unlink it first to link a different chat.'
            });
        }

        const code = crypto.randomBytes(24).toString('base64url');
        const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS);

        await User.updateOne(
            { _id: userId },
            { $set: { telegramLinkCodeHash: hashLinkCode(code), telegramLinkCodeExpiresAt: expiresAt } }
        );

        return res.status(200).json({
            deepLink: `https://t.me/${BOT_USERNAME}?start=${code}`,
            expiresAt
        });
    } catch (error: any) {
        console.error('[TelegramProviderLinkCode] Error:', error.message);
        return res.status(500).json({ message: 'Internal server error' });
    }
};

/**
 * Complete a provider link from a "/start <code>" the bot received.
 *
 * Returns a message to reply with, or null when the payload is not a link code
 * (then the webhook falls through to its normal greeting).
 */
const consumeProviderLinkCode = async (
    code: string,
    chatId: string,
    telegramId: string,
    lang: 'am' | 'en'
): Promise<string | null> => {
    const candidate = await User.findOne({
        telegramLinkCodeHash: hashLinkCode(code)
    }).select('_id role telegramLinkCodeExpiresAt');

    if (!candidate) return null;

    // Expired codes are cleared rather than left to linger.
    if (!candidate.telegramLinkCodeExpiresAt || candidate.telegramLinkCodeExpiresAt.getTime() < Date.now()) {
        await User.updateOne(
            { _id: candidate._id },
            { $unset: { telegramLinkCodeHash: '', telegramLinkCodeExpiresAt: '' } }
        );
        return lang === 'am'
            ? '⌛ የማገናኘት ኮድ ጊዜው አልፎበታል። teraye.com ላይ በድጋሚ ይሞክሩ።'
            : '⌛ That link code has expired. Generate a new one at teraye.com.';
    }

    // One Telegram account cannot stand in for two users.
    const taken = await User.findOne({
        telegramChatId: String(chatId),
        _id: { $ne: candidate._id }
    }).select('_id').lean();

    if (taken) {
        return lang === 'am'
            ? '⚠️ ይህ የቴሌግራም መለያ ከሌላ መለያ ጋር ተገናኝቷል።'
            : '⚠️ This Telegram account is already linked to a different Teraye account.';
    }

    await User.updateOne(
        { _id: candidate._id },
        {
            $set: {
                telegramId: String(telegramId),
                telegramChatId: String(chatId),
                telegramLinkedAt: new Date()
            },
            $unset: { telegramLinkCodeHash: '', telegramLinkCodeExpiresAt: '' }
        }
    );

    console.log(`[Telegram] Linked chat ${chatId} to ${candidate.role} ${candidate._id}`);

    return lang === 'am'
        ? '✅ ተገናኝቷል! የመለያዎ ማሳወቂያዎች አሁን በቴሌግራም ይደርሳሉ።'
        : '✅ Linked! Your account notifications will now arrive here on Telegram.';
};

const MINI_APP_URL = process.env.TELEGRAM_MINI_APP_URL || 'https://teraye.com/tg';

/**
 * What the bot says when someone talks to it.
 *
 * The Mini App button sits beside the message box, which is only visible once
 * a chat is open — so anyone arriving from a forwarded link or a search types
 * /start first. That used to be met with silence: the webhook verified its
 * secret, returned 200 and dropped the update. A front door that answers
 * nothing loses the people most likely to try.
 *
 * Every reply carries the web_app button, so the answer itself opens booking.
 */
const REPLIES: Record<string, { en: string; am: string }> = {
    '/start': {
        en: '<b>ተራዬ Teraye</b>\n\nBook appointments at clinics, banks, salons and government offices across Ethiopia — and skip the queue.\n\n• Free for you, always\n• An SMS reminder before your turn\n• See how many people are ahead of you\n\nTap below to book in about 30 seconds.',
        am: '<b>ተራዬ Teraye</b>\n\nበኢትዮጵያ በሚገኙ ክሊኒኮች፣ ባንኮች፣ ሳሎኖች እና የመንግስት ጽሕፈት ቤቶች ቀጠሮ ያስይዙ — ሰልፍ አይጠብቁ።\n\n• ለእርስዎ ሁሌም ነጻ\n• ከተራዎ በፊት በኤስኤምኤስ ማስታወሻ\n• ስንት ሰው እንደቀደመዎት ይዩ\n\nበ30 ሰከንድ ለማስያዝ ከታች ይጫኑ።',
    },
    '/book': {
        en: 'Open Teraye to pick a service, a date and a time.',
        am: 'አገልግሎት፣ ቀን እና ሰዓት ለመምረጥ ተራዬን ይክፈቱ።',
    },
    '/status': {
        en: 'Open Teraye to see your booking and your place in the queue.',
        am: 'ቀጠሮዎንና የተራዎን ቦታ ለማየት ተራዬን ይክፈቱ።',
    },
    '/help': {
        en: '<b>How Teraye works</b>\n\n1. Pick the clinic, bank, salon or office you need\n2. Choose a free time slot\n3. Arrive at your time — no queue\n\nBooking is free. We send an SMS before your turn.\n\nQuestions: info@easymaz.com',
        am: '<b>ተራዬ እንዴት ይሰራል</b>\n\n1. የሚፈልጉትን ክሊኒክ፣ ባንክ፣ ሳሎን ወይም ጽሕፈት ቤት ይምረጡ\n2. ነጻ ሰዓት ይምረጡ\n3. በሰዓትዎ ይምጡ — ሰልፍ የለም\n\nቀጠሮ ማስያዝ ነጻ ነው። ከተራዎ በፊት ኤስኤምኤስ እንልካለን።\n\nጥያቄ: info@easymaz.com',
    },
};

const BUTTON_LABEL = { en: 'Book an appointment', am: 'ቀጠሮ ያስይዙ' };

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

    // Acknowledge first: Telegram retries anything it does not hear back about
    // quickly, and a reply that fails should not become a redelivery loop.
    res.status(200).json({ ok: true });

    try {
        const message = req.body?.message;
        const chatId = message?.chat?.id;
        const text: string = (message?.text || '').trim();
        if (!chatId || !text.startsWith('/')) return;

        // "/start payload" and "/start@teraye_newe_bot" both resolve to /start.
        const command = text.split(/[\s@]/)[0].toLowerCase();
        const lang = message?.from?.language_code === 'am' ? 'am' : 'en';

        // "/start <code>" may be a provider completing a Telegram link. Only a
        // payload that matches a live code is treated as one; anything else
        // falls through to the normal greeting.
        const payload = text.split(/\s+/)[1];
        if (command === '/start' && payload) {
            const linkReply = await consumeProviderLinkCode(
                payload,
                String(chatId),
                String(message?.from?.id ?? chatId),
                lang
            );
            if (linkReply) {
                await sendTelegramMessage(String(chatId), linkReply, 'HTML');
                return;
            }
        }

        const reply = REPLIES[command] ?? REPLIES['/help'];

        await sendTelegramMessage(String(chatId), reply[lang], 'HTML', {
            inline_keyboard: [[{ text: BUTTON_LABEL[lang], web_app: { url: MINI_APP_URL } }]],
        });
    } catch (error: any) {
        // The response has already gone; a failure here is ours to log, not
        // Telegram's to retry.
        console.error('[Telegram] webhook reply failed:', error.message);
    }
};