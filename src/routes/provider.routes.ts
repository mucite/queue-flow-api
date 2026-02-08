import { Router } from 'express';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import requireActiveSubscription from '../middleware/requireActiveSubscription.js';
import { checkCanCreateService, checkCanAddDesk, checkCanAddStaff } from '../middleware/subscriptionLimits.js';
import { registerProvider, getMyServices, getMyStaff, registerProviderStaff, createProviderService, updateProviderService, getMyProfile, updateMyProfile, deleteProviderService, deleteProviderStaff, updateProviderStaff, deleteProviderAccount } from '../controllers/provider.controller.js';

const router = Router();

router.post('/register', registerProvider);

// Profile routes - always accessible (needed to view profile and complete payment)
router.get('/me/profile', auth, role('PROVIDER'), getMyProfile);
router.patch('/me/profile', auth, role('PROVIDER'), updateMyProfile);
router.delete('/me', auth, role('PROVIDER'), deleteProviderAccount);

// Service routes - require active subscription (blocked if payment pending)
router.get('/me/services', auth, role('PROVIDER'), requireActiveSubscription, getMyServices);
router.post('/me/services', auth, role('PROVIDER'), requireActiveSubscription, checkCanCreateService, createProviderService);
router.patch('/me/services/:id', auth, role('PROVIDER'), requireActiveSubscription, checkCanAddDesk, updateProviderService);
router.delete('/me/services/:id', auth, role('PROVIDER'), requireActiveSubscription, deleteProviderService);

// Staff routes - require active subscription (blocked if payment pending)
router.get('/me/staff', auth, role('PROVIDER'), requireActiveSubscription, getMyStaff);
router.post('/me/staff', auth, role('PROVIDER'), requireActiveSubscription, checkCanAddStaff, registerProviderStaff);
router.patch('/me/staff/:id', auth, role('PROVIDER'), requireActiveSubscription, updateProviderStaff);
router.delete('/me/staff/:id', auth, role('PROVIDER'), requireActiveSubscription, deleteProviderStaff);

export default router;
