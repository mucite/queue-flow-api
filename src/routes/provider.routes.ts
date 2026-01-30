import { Router } from 'express';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import { checkCanCreateService, checkCanAddDesk } from '../middleware/subscriptionLimits.js';
import { registerProvider, getMyServices, getMyStaff, registerProviderStaff, createProviderService, updateProviderService, getMyProfile, updateMyProfile, deleteProviderService, deleteProviderStaff, updateProviderStaff, deleteProviderAccount } from '../controllers/provider.controller.js';

const router = Router();

router.post('/register', registerProvider);
router.get('/me/services', auth, role('PROVIDER'), getMyServices);
router.get('/me/profile', auth, role('PROVIDER'), getMyProfile);
router.patch('/me/profile', auth, role('PROVIDER'), updateMyProfile);
router.delete('/me', auth, role('PROVIDER'), deleteProviderAccount);

// Service routes with subscription limits
router.post('/me/services', auth, role('PROVIDER'), checkCanCreateService, createProviderService);
router.patch('/me/services/:id', auth, role('PROVIDER'), checkCanAddDesk, updateProviderService);
router.delete('/me/services/:id', auth, role('PROVIDER'), deleteProviderService);

router.get('/me/staff', auth, role('PROVIDER'), getMyStaff);
router.post('/me/staff', auth, role('PROVIDER'), registerProviderStaff);
router.patch('/me/staff/:id', auth, role('PROVIDER'), updateProviderStaff);
router.delete('/me/staff/:id', auth, role('PROVIDER'), deleteProviderStaff);

export default router;
