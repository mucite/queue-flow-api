import { Router } from 'express';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import { payoutPreview, payoutMarkPaid, payoutLineItems, settlementBalance } from '../controllers/payout.controller.js';

const router = Router();

router.get('/preview', auth, role('ADMIN'), payoutPreview);
router.get('/line-items', auth, role('ADMIN'), payoutLineItems);
router.get('/settlement-balance', auth, role('ADMIN'), settlementBalance);
router.post('/mark-paid', auth, role('ADMIN'), payoutMarkPaid);

export default router;
