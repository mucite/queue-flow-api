import { Router } from 'express';
import { connectQueueEvents, getQueue } from '../controllers/publicQueue.controller.js';
import { getPublicNews } from '../controllers/publicNews.controller.js';

const router = Router();

router.get('/queue', getQueue);
router.get('/queue/events', connectQueueEvents);
router.get('/news', getPublicNews);

export default router;
