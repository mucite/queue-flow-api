import { Router } from 'express';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import { enforceServiceLimit, enforceStaffLimit, enforceBranchLimit } from '../middleware/tierLimits.js';
import { registerProvider, getMyServices, getMyStaff, registerProviderStaff, createProviderService, updateProviderService, getMyProfile, updateMyProfile, deleteProviderService, deleteProviderStaff, updateProviderStaff, deleteProviderAccount, resetProviderStaffPassword } from '../controllers/provider.controller.js';

const router = Router();

router.post('/register', registerProvider);

// Profile routes - always accessible (needed to view profile and complete payment)
router.get('/me/profile', auth, role('PROVIDER'), getMyProfile);
router.patch('/me/profile', auth, role('PROVIDER'), updateMyProfile);
router.delete('/me', auth, role('PROVIDER'), deleteProviderAccount);

// Service routes
router.get('/me/services', auth, role('PROVIDER'), getMyServices);
router.post('/me/services', auth, role('PROVIDER'), enforceServiceLimit, enforceBranchLimit, createProviderService);
router.patch('/me/services/:id', auth, role('PROVIDER'), enforceBranchLimit, updateProviderService);
router.delete('/me/services/:id', auth, role('PROVIDER'), deleteProviderService);

// Staff routes
router.get('/me/staff', auth, role('PROVIDER'), getMyStaff);
router.post('/me/staff', auth, role('PROVIDER'), enforceStaffLimit, registerProviderStaff);
router.patch('/me/staff/:id', auth, role('PROVIDER'), updateProviderStaff);
router.delete('/me/staff/:id', auth, role('PROVIDER'), deleteProviderStaff);
// Issues a fresh temporary password when a staff member has lost theirs
router.post('/me/staff/:id/reset-password', auth, role('PROVIDER'), resetProviderStaffPassword);

export default router;
