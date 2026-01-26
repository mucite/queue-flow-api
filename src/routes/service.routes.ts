import { Router } from 'express';
import { getServices } from '../controllers/service.controller';
import auth from '../middleware/auth';

const router = Router();

router.get('/', auth, getServices);

export default router;
