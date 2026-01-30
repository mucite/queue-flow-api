import { Router } from 'express';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import { platformEarnings, markPlatformWithdrawn } from '../controllers/platform.controller.js';

const router = Router();

router.get('/earnings', auth, role('ADMIN'), platformEarnings);
router.post('/withdraw', auth, role('ADMIN'), markPlatformWithdrawn);

export default router;
