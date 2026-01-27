import { Router } from 'express';
import auth from '../middleware/auth';
import role from '../middleware/role';
import {
    createSubscriptionInvoice,
    listSubscriptions,
    createFreeTrial,
    generateMonthlyInvoices,
    initializeSubscriptionPayment,
    checkSubscriptionPaymentStatus
} from '../controllers/subscription.controller';

const router = Router();

// Admin routes
router.post('/invoices', auth, role('ADMIN'), createSubscriptionInvoice);
router.get('/invoices', auth, role('ADMIN'), listSubscriptions);
router.post('/invoices/generate', auth, role('ADMIN'), generateMonthlyInvoices);
router.post('/trial', auth, role('ADMIN'), createFreeTrial);

// Provider payment routes (Chapa integration)
router.post('/pay', auth, role('PROVIDER'), initializeSubscriptionPayment);
router.get('/payment-status/:paymentId', auth, role('PROVIDER'), checkSubscriptionPaymentStatus);

export default router;
