import { Router } from 'express';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import {
    triggerTimeoutCheck,
    getTimeoutStats,
    getOverrideStats,
    toggleProviderOnSiteBooking,
    getAllProviders,
    retrieveOTP
} from '../controllers/admin.controller.js';
import {
    getMoneyOverview,
    getTransactionHistory,
    getDailyMoneyFlow
} from '../controllers/admin.money.controller.js';
import {
    activateService,
    deactivateService,
    bulkActivateByPriority,
    getRolloutStatus,
    updateServiceMetadata,
    getPendingActivation
} from '../controllers/admin.service.controller.js';
import {
    generateTaxReport,
    generateTaxSummary
} from '../controllers/taxReport.controller.js';
import { validate, validators } from '../middleware/validation.js';

const router = Router();

router.post('/timeout/trigger', auth, role('ADMIN'), triggerTimeoutCheck);
router.get('/timeout/stats', auth, role('ADMIN'), getTimeoutStats);
router.get('/timeout/overrides', auth, role('ADMIN'), getOverrideStats);

router.get('/providers/all', auth, role('ADMIN'), getAllProviders);
router.patch('/providers/:providerId/add-ons/on-site-booking', auth, role('ADMIN'), toggleProviderOnSiteBooking);

// OTP retrieval for customer support (when SMS fails)
router.post('/retrieve-otp',
    auth,
    role('ADMIN', 'STAFF'),
    validate([validators.ethiopianPhone]),
    retrieveOTP
);

router.get('/money/overview', auth, role('ADMIN'), getMoneyOverview);
router.get('/money/transactions', auth, role('ADMIN'), getTransactionHistory);
router.get('/money/daily-flow', auth, role('ADMIN'), getDailyMoneyFlow);

router.get('/services/rollout-status', auth, role('ADMIN'), getRolloutStatus);
router.get('/services/pending-activation', auth, role('ADMIN'), getPendingActivation);
router.post('/services/:id/activate', auth, role('ADMIN'), activateService);
router.post('/services/:id/deactivate', auth, role('ADMIN'), deactivateService);
router.post('/services/activate-by-priority', auth, role('ADMIN'), bulkActivateByPriority);
router.patch('/services/:id/metadata', auth, role('ADMIN'), updateServiceMetadata);

router.get('/tax-report', auth, role('ADMIN'), generateTaxReport);
router.get('/tax-summary', auth, role('ADMIN'), generateTaxSummary);

export default router;
