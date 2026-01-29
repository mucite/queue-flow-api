import { Router } from 'express';
import { getServices, updateService } from '../controllers/service.controller';
import auth from '../middleware/auth';
import role from '../middleware/role';

const router = Router();

router.get('/', auth, getServices);
router.patch('/:id', auth, role('ADMIN'), updateService);

export default router;
