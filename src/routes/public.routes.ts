import { Router } from 'express';
import { connectQueueEvents, getQueue } from '../controllers/publicQueue.controller.js';
import { listPublicProviders, getPublicProvider } from '../controllers/publicDirectory.controller.js';
import { createReadLimiter } from '../middleware/rateLimit.js';

const router = Router();

router.get('/queue', getQueue);
router.get('/queue/events', connectQueueEvents);

// Unauthenticated and cacheable, so they carry their own read limit on top of
// the global one — these are the endpoints a scraper would find first.
const readLimiter = createReadLimiter();
router.get('/providers', readLimiter, listPublicProviders);
router.get('/providers/:slug', readLimiter, getPublicProvider);

export default router;
