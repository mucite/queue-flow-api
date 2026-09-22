import { Router } from 'express';
import { getEmbedFrame, getEmbedLoader, getEmbedSummary } from '../controllers/embed.controller.js';
import { createReadLimiter } from '../middleware/rateLimit.js';

const router = Router();

// Unauthenticated, cacheable, and linked from other people's websites, so these
// carry their own read limit on top of the global one. A widget on a busy
// partner page is the highest-volume unauthenticated traffic in the system.
const readLimiter = createReadLimiter();

router.get('/:slug', readLimiter, getEmbedFrame);
router.get('/:slug/summary', readLimiter, getEmbedSummary);
router.get('/:slug/widget.js', readLimiter, getEmbedLoader);

export default router;
