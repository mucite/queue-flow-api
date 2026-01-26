import { Router } from 'express';
import auth from '../middleware/auth';
import role from '../middleware/role';
import { createSubscriptionInvoice, listSubscriptions, markSubscriptionPaid, submitSubscriptionPayment, createFreeTrial, generateMonthlyInvoices, declineSubscriptionInvoice } from '../controllers/subscription.controller';

const router = Router();

router.post('/invoices', auth, role('ADMIN'), createSubscriptionInvoice);
router.get('/invoices', auth, role('ADMIN'), listSubscriptions);
router.patch('/invoices/:id/paid', auth, role('ADMIN'), markSubscriptionPaid);
router.patch('/invoices/:id/decline', auth, role('ADMIN'), declineSubscriptionInvoice);
router.post('/invoices/generate', auth, role('ADMIN'), generateMonthlyInvoices);
router.post('/invoices/:id/submit-payment', auth, role('PROVIDER'), submitSubscriptionPayment);
router.post('/trial', auth, role('ADMIN'), createFreeTrial);

export default router;
