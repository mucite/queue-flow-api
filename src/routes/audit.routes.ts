import { Router } from 'express';
import {
    getMyAuditLogs,
    getAllAuditLogs,
    getResourceAuditLogs,
    getAuditStats,
    getProviderServiceAuditLogs
} from '../controllers/audit.controller';
import auth from '../middleware/auth';
import role from '../middleware/role';

const router = Router();

// All authenticated users can view their own audit logs
router.get('/my', auth, getMyAuditLogs);

// Provider-specific audit logs
router.get('/provider/services', auth, role('PROVIDER'), getProviderServiceAuditLogs);

// Admin-only routes
router.get('/all', auth, role('ADMIN'), getAllAuditLogs);
router.get('/resource/:resourceId', auth, role('ADMIN'), getResourceAuditLogs);
router.get('/stats', auth, role('ADMIN'), getAuditStats);

export default router;