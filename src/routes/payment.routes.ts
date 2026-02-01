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
        body('appointmentId').isMongoId().withMessage('Invalid appointment ID'),
        body('amount').isFloat({ min: 0, max: 100000 }).withMessage('Amount must be between 0 and 100,000'),
        body('firstName').isString().isLength({ min: 2, max: 50 }).withMessage('firstName: 2-50 characters'),
        body('lastName').isString().isLength({ min: 2, max: 50 }).withMessage('lastName: 2-50 characters'),
        body('email').isEmail().normalizeEmail().withMessage('Invalid email'),
        body('phone').optional().matches(/^0[79]\d{8}$/).withMessage('Invalid Ethiopian phone (09xxxxxxxx or 07xxxxxxxx)'),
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