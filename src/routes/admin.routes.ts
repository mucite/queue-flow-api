import { Router } from 'express';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import {
    triggerTimeoutCheck,
    getTimeoutStats,
    getOverrideStats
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

const router = Router();

// Appointment timeout management
router.post('/timeout/trigger', auth, role('ADMIN'), triggerTimeoutCheck);
router.get('/timeout/stats', auth, role('ADMIN'), getTimeoutStats);
router.get('/timeout/overrides', auth, role('ADMIN'), getOverrideStats);

// Money monitoring and financial statistics
router.get('/money/overview', auth, role('ADMIN'), getMoneyOverview);
router.get('/money/transactions', auth, role('ADMIN'), getTransactionHistory);
router.get('/money/daily-flow', auth, role('ADMIN'), getDailyMoneyFlow);

// Service rollout management
router.get('/services/rollout-status', auth, role('ADMIN'), getRolloutStatus);
router.get('/services/pending-activation', auth, role('ADMIN'), getPendingActivation);
router.post('/services/:id/activate', auth, role('ADMIN'), activateService);
router.post('/services/:id/deactivate', auth, role('ADMIN'), deactivateService);
router.post('/services/activate-by-priority', auth, role('ADMIN'), bulkActivateByPriority);
router.patch('/services/:id/metadata', auth, role('ADMIN'), updateServiceMetadata);

export default router;
