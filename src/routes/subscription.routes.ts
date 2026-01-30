import { Router } from 'express';
import auth from '../middleware/auth';
import role from '../middleware/role';
import {
    getTierConfigurations,
    getMySubscription,
    upgradeToStandard,
    upgradeToTier,
    initializePaidTierPayment,
    checkPaymentStatus,
    listAllSubscriptions,
    generateMonthlyInvoices,
    grantTierTrial,
    downgradeSubscription,
    adminChangeTier
} from '../controllers/subscription.controller';

const router = Router();

// Public routes (no auth required)
router.get('/tiers', getTierConfigurations);

// Provider routes
router.get('/me', auth, role('PROVIDER'), getMySubscription);
router.post('/upgrade-to-standard', auth, role('PROVIDER'), upgradeToStandard);
router.post('/upgrade-tier', auth, role('PROVIDER'), upgradeToTier);
router.post('/pay', auth, role('PROVIDER'), initializePaidTierPayment);
router.get('/payment-status/:paymentId', auth, role('PROVIDER'), checkPaymentStatus);
router.post('/downgrade-tier', auth, role('PROVIDER'), downgradeSubscription);

// Admin routes
router.get('/all', auth, role('ADMIN'), listAllSubscriptions);
router.post('/generate-invoices', auth, role('ADMIN'), generateMonthlyInvoices);
router.post('/grant-trial', auth, role('ADMIN'), grantTierTrial);
router.post('/admin/change-tier', auth, role('ADMIN'), adminChangeTier);

export default router;