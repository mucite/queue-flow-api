import { Router } from 'express';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import {
    triggerTimeoutCheck,
    getAllProviders,
    retrieveOTP,
    getAttentionCounts
} from '../controllers/admin.controller.js';
import {
    activateService,
    deactivateService,
    bulkActivateByPriority,
    getRolloutStatus,
    updateServiceMetadata,
    getPendingActivation
} from '../controllers/admin.service.controller.js';
import { validate, validators } from '../middleware/validation.js';

const router = Router();

router.post('/timeout/trigger', auth, role('ADMIN'), triggerTimeoutCheck);

router.get('/providers/all', auth, role('ADMIN'), getAllProviders);

// Badge counts for the admin menu and bell
router.get('/attention', auth, role('ADMIN'), getAttentionCounts);

router.post('/retrieve-otp',
    auth,
    role('ADMIN', 'STAFF'),
    validate([validators.ethiopianPhone]),
    retrieveOTP
);

router.get('/services/rollout-status', auth, role('ADMIN'), getRolloutStatus);
router.get('/services/pending-activation', auth, role('ADMIN'), getPendingActivation);
router.post('/services/:id/activate', auth, role('ADMIN'), activateService);
router.post('/services/:id/deactivate', auth, role('ADMIN'), deactivateService);
router.post('/services/activate-by-priority', auth, role('ADMIN'), bulkActivateByPriority);
router.patch('/services/:id/metadata', auth, role('ADMIN'), updateServiceMetadata);

export default router;
