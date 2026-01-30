import { Router } from 'express';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import {
    assignProvider,
    listProviderRequests,
    approveProviderService,
    declineProviderService,
    getMe,
    updateMyProfile,
    listUsers,
    deactivateUser,
    activateUser,
    deleteUser,
    freezeProvider,
    unfreezeProvider,
    remindProviderInvoices,
    listSecurityEvents
} from '../controllers/user.controller.js';

const router = Router();

router.get('/me', auth, getMe);
router.patch('/me/profile', auth, updateMyProfile);
router.patch('/:id/assign-provider', auth, role('ADMIN'), assignProvider);
router.get('/providers/requests', auth, role('ADMIN'), listProviderRequests);
router.patch('/providers/services/:id/approve', auth, role('ADMIN'), approveProviderService);
router.patch('/providers/services/:id/decline', auth, role('ADMIN'), declineProviderService);
router.get('/', auth, role('ADMIN'), listUsers);
router.patch('/:id/deactivate', auth, role('ADMIN'), deactivateUser);
router.patch('/:id/activate', auth, role('ADMIN'), activateUser);
router.delete('/:id', auth, role('ADMIN'), deleteUser);
router.patch('/providers/:id/freeze', auth, role('ADMIN'), freezeProvider);
router.patch('/providers/:id/unfreeze', auth, role('ADMIN'), unfreezeProvider);
router.post('/providers/:id/remind-invoices', auth, role('ADMIN'), remindProviderInvoices);
router.get('/security-events', auth, role('ADMIN'), listSecurityEvents);

export default router;
