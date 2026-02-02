import { Router } from 'express';
import {
    initializeBookingPayment,
    chapaWebhook,
    checkPaymentStatus
} from '../controllers/payment.controller.js';
import auth from '../middleware/auth.js';
import { validate, validators } from '../middleware/validation.js';
import { body } from 'express-validator';
import { createBookingLimiter, createReadLimiter } from '../middleware/rateLimit.js';
import { requireTurnstile } from '../utils/turnstile.js';

const router = Router();

// Rate limiters for payment endpoints
const bookingLimiter = createBookingLimiter();
const readLimiter = createReadLimiter();

// Initialize payment for booking with validation, rate limiting, and bot protection
router.post('/initialize-payment',
    auth,
    bookingLimiter, // Prevent booking spam (10/min)
    requireTurnstile(), // Prevent bots (Cloudflare verification)
    validate([
        body('serviceId').isMongoId().withMessage('Invalid service ID'),
        body('appointmentDate').isISO8601().withMessage('Invalid appointment date'),
        body('providerName').optional().isString().withMessage('Invalid provider name'),
        body('subCity').optional().isString().withMessage('Invalid sub city'),
        body('woreda').optional().isString().withMessage('Invalid woreda'),
        body('slotInterval').optional().isInt({ min: 5, max: 120 }).withMessage('Slot interval must be between 5-120 minutes'),
        body('estimatedTravelMinutes').optional().isInt({ min: 0, max: 180 }).withMessage('Travel time must be between 0-180 minutes'),
        body('turnstileToken').optional().isString().withMessage('Invalid bot verification token'),
    ]),
    initializeBookingPayment
);

// Check payment status with validation and rate limiting
router.get('/payment-status/:paymentId',
    auth,
    readLimiter, // Prevent status check spam (200 req/min)
    validate([
        validators.mongoId('paymentId'),
    ]),
    checkPaymentStatus
);

// Chapa webhook (no auth - comes from Chapa)
// Note: Webhook validation happens in controller (signature verification)
router.post('/webhooks/chapa', chapaWebhook);

export default router;