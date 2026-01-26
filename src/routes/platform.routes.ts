import { Router } from 'express';
import auth from '../middleware/auth';
import role from '../middleware/role';
import { platformEarnings, markPlatformWithdrawn } from '../controllers/platform.controller';

const router = Router();

router.get('/earnings', auth, role('ADMIN'), platformEarnings);
router.post('/withdraw', auth, role('ADMIN'), markPlatformWithdrawn);

export default router;
