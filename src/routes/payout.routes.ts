import { Router } from 'express';
import auth from '../middleware/auth';
import role from '../middleware/role';
import { payoutPreview, payoutMarkPaid, payoutLineItems } from '../controllers/payout.controller';

const router = Router();

router.get('/preview', auth, role('ADMIN'), payoutPreview);
router.get('/line-items', auth, role('ADMIN'), payoutLineItems);
router.post('/mark-paid', auth, role('ADMIN'), payoutMarkPaid);

export default router;
