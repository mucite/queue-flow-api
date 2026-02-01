import { Router } from 'express';
import {
    initializeBookingPayment,
    chapaWebhook,
    checkPaymentStatus
} from '../controllers/payment.controller.js';
import auth from '../middleware/auth.js';
import { validate, validators } from '../middleware/validation.js';
import { body } from 'express-validator';

const router = Router();

// Initialize payment for booking with validation
router.post('/initialize-payment',
    auth,
    validate([
        body('serviceId').isMongoId().withMessage('Invalid service ID'),
        body('appointmentDate').isISO8601().withMessage('Invalid appointment date'),
        body('providerName').optional().isString().withMessage('Invalid provider name'),
        body('subCity').optional().isString().withMessage('Invalid sub city'),
        body('woreda').optional().isString().withMessage('Invalid woreda'),
        body('slotInterval').optional().isInt({ min: 5, max: 120 }).withMessage('Slot interval must be between 5-120 minutes'),
        body('estimatedTravelMinutes').optional().isInt({ min: 0, max: 180 }).withMessage('Travel time must be between 0-180 minutes'),
    ]),
    initializeBookingPayment
);

// Check payment status with validation
router.get('/payment-status/:paymentId',
    auth,
    validate([
        validators.mongoId('paymentId'),
    ]),
    checkPaymentStatus
);

// Chapa webhook (no auth - comes from Chapa)
// Note: Webhook validation happens in controller (signature verification)
router.post('/webhooks/chapa', chapaWebhook);

export default router;