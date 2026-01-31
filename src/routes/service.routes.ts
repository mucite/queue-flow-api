import { Router } from 'express';
import {
    getServices,
    updateService,
    getMvpServices,
    getServiceCategories
} from '../controllers/service.controller.js';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';

const router = Router();

// Public/customer routes
router.get('/', auth, getServices);
router.get('/mvp', auth, getMvpServices); // Get MVP services only (Priority 1, Active)
router.get('/categories', auth, getServiceCategories); // Get categories with counts

// Admin routes
router.patch('/:id', auth, role('ADMIN'), updateService);

export default router;
