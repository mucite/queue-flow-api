import { Router } from 'express';
import {
    initializeBookingPayment,
    chapaWebhook,
    checkPaymentStatus
} from '../controllers/payment.controller.js';
import auth from '../middleware/auth.js';

const router = Router();

// Initialize payment for booking
router.post('/initialize-payment', auth, initializeBookingPayment);

// Check payment status
router.get('/payment-status/:paymentId', auth, checkPaymentStatus);

// Chapa webhook (no auth - comes from Chapa)
router.post('/webhooks/chapa', chapaWebhook);

export default router;