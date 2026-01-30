import { Router } from 'express';
import sseAuth from '../middleware/sseAuth.js';
import { connectEvents } from '../controllers/events.controller.js';

const router = Router();

router.get('/', sseAuth, connectEvents);

export default router;
