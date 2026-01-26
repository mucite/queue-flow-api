import { Router } from 'express';
import { register, login, registerStaff, logout } from '../controllers/auth.controller';
import auth from '../middleware/auth';
import role from '../middleware/role';
import { createLoginLimiter } from '../middleware/rateLimit';
const router = Router();

router.post('/register', register);
router.post('/login', createLoginLimiter(), login);
router.post('/logout', logout);
router.post('/register/staff', auth, role('ADMIN'), registerStaff);

export default router;
