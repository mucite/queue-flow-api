import { Router } from 'express';
import { getKiosk, issueKioskTicket } from '../controllers/kiosk.controller.js';
import { createRateLimiter, createReadLimiter } from '../middleware/rateLimit.js';

const router = Router();

// The link's secret is the credential. A kiosk prints for one person at a
// time, so a few a minute is plenty; a held-down button or a leaked link
// can't empty the day's quota in seconds.
const ticketLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 12,
    blockMs: 60 * 1000,
    keyPrefix: 'kiosk-ticket',
    getKey: req => String(req.params.token ?? req.ip),
});

router.get('/:token', createReadLimiter(), getKiosk);
router.post('/:token/tickets', ticketLimiter, issueKioskTicket);

export default router;
