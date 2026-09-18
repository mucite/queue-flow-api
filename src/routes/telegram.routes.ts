import { Router } from 'express';
import { body } from 'express-validator';
import {
    telegramAuth,
    telegramRequestOTP,
    telegramLink,
    telegramLinkContact,
    telegramUnlink,
    telegramProviderLinkCode,
    telegramWebhook,
    telegramBook,
} from '../controllers/telegram.controller.js';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import { validate, validators } from '../middleware/validation.js';
import { createRateLimiter, createLoginLimiter, createBookingLimiter, createSmsLimiter, createSmsSourceLimiter } from '../middleware/rateLimit.js';

const router = Router();

// POST /api/telegram/auth — validate initData and return JWT or requiresPhone
// One-tap contact linking. Rate limited like a login, because it mints a token.
router.post('/link-contact',
    createLoginLimiter(),
    validate([
        body('initData').notEmpty().withMessage('initData is required'),
        body('contact').notEmpty().withMessage('contact is required'),
    ]),
    telegramLinkContact
);

router.post('/auth',
    createRateLimiter({
        windowMs: 60 * 1000,
        max: 30,
        blockMs: 60 * 1000,
        keyPrefix: 'tg-auth',
    }),
    validate([
        body('initData').notEmpty().withMessage('initData is required'),
    ]),
    telegramAuth
);

// POST /api/telegram/request-otp — send OTP to phone (new or existing users)
router.post('/request-otp',
    createSmsSourceLimiter(),
    createSmsLimiter(),
    createLoginLimiter(),
    validate([validators.ethiopianPhone]),
    telegramRequestOTP
);

// POST /api/telegram/link — verify OTP and link Telegram ID to account
router.post('/link',
    createRateLimiter({
        windowMs: 15 * 60 * 1000, // 15-minute window
        max: 20,                   // generous — registration flow needs 2 calls per attempt
        blockMs: 2 * 60 * 1000,   // 2-minute block (not 5)
        keyPrefix: 'tg-link',
        getKey: req => {
            const phone = String(req.body?.phone || '').trim();
            return `${req.ip}:${phone}`;
        },
    }),
    validate([
        validators.ethiopianPhone,
        body('otp').isLength({ min: 6, max: 6 }).withMessage('OTP must be 6 digits'),
        body('telegramId').notEmpty().withMessage('telegramId is required'),
    ]),
    telegramLink
);

// POST /api/telegram/book — initialize Chapa payment for booking (no Turnstile required)
router.post('/book',
    auth,
    createBookingLimiter(),
    validate([
        body('serviceId').isMongoId().withMessage('Invalid service ID'),
        body('appointmentDate').isISO8601().withMessage('Invalid appointment date'),
    ]),
    telegramBook
);

// POST /api/telegram/unlink — remove Telegram linkage (requires auth)
router.post('/unlink', auth, telegramUnlink);

// POST /api/telegram/provider/link-code — mint a one-time bot deep link so a
// provider (or their staff) can receive account notices on Telegram instead of SMS
router.post('/provider/link-code',
    auth,
    role('PROVIDER', 'STAFF', 'ADMIN'),
    createRateLimiter({
        windowMs: 15 * 60 * 1000,
        max: 10,
        blockMs: 5 * 60 * 1000,
        keyPrefix: 'tg-provider-link',
    }),
    telegramProviderLinkCode
);

// POST /api/telegram/webhook — receive Telegram Bot API updates (no auth middleware)
router.post('/webhook', telegramWebhook);

export default router;