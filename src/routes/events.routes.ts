import { Router } from 'express';
import sseAuth from '../middleware/sseAuth';
import { connectEvents } from '../controllers/events.controller';

const router = Router();

router.get('/', sseAuth, connectEvents);

export default router;
