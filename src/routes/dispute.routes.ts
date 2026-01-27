import { Router } from 'express';
import disputeController from '../controllers/dispute.controller';
import auth from '../middleware/auth';
import role from '../middleware/role';

const router = Router();

// Customer routes
router.post('/disputes', auth, disputeController.createDispute);
router.get('/disputes/me', auth, disputeController.getMyDisputes);

// Admin routes
router.get('/disputes', auth, role('ADMIN'), disputeController.listDisputes);
router.post('/disputes/:id/refund', auth, role('ADMIN'), disputeController.resolveDisputeWithRefund);
router.post('/disputes/:id/reject', auth, role('ADMIN'), disputeController.rejectDispute);

export default router;