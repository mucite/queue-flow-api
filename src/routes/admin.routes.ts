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

const router = Router();

// Appointment timeout management
router.post('/timeout/trigger', auth, role('ADMIN'), triggerTimeoutCheck);
router.get('/timeout/stats', auth, role('ADMIN'), getTimeoutStats);
router.get('/timeout/overrides', auth, role('ADMIN'), getOverrideStats);

// Money monitoring and financial statistics
router.get('/money/overview', auth, role('ADMIN'), getMoneyOverview);
router.get('/money/transactions', auth, role('ADMIN'), getTransactionHistory);
router.get('/money/daily-flow', auth, role('ADMIN'), getDailyMoneyFlow);

export default router;
