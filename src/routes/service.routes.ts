import { Router } from 'express';
import { getServices, updateService } from '../controllers/service.controller.js';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';

const router = Router();

router.get('/', auth, getServices);
router.patch('/:id', auth, role('ADMIN'), updateService);

export default router;
