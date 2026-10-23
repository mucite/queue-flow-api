import { Router } from 'express';
import { getAllAuditLogs } from '../controllers/audit.controller.js';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';

const router = Router();

// One log, for the platform admin: sign-ins, passwords, staff accounts,
// payments and plans, cancellations
router.get('/all', auth, role('ADMIN'), getAllAuditLogs);

export default router;
