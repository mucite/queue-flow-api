import { Router } from 'express';
import { getKiosk, issueKioskTicket } from '../controllers/kiosk.controller.js';
import { createRateLimiter, createReadLimiter } from '../middleware/rateLimit.js';

const router = Router();

// The link's secret is the credential. A kiosk prints for one person at a
// time: a ticket every 20 seconds and four in two minutes is plenty for a
// line at the door, but slow for one person collecting numbers to sell, and
// a held-down button or a leaked link can't empty the day in seconds.
const ticketGap = createRateLimiter({
    windowMs: 20 * 1000,
    max: 1,
    blockMs: 20 * 1000,
    keyPrefix: 'kiosk-ticket-gap',
    getKey: req => String(req.params.token ?? req.ip),
});
const ticketPace = createRateLimiter({
    windowMs: 2 * 60 * 1000,
    max: 4,
    blockMs: 60 * 1000,
    keyPrefix: 'kiosk-ticket',
    getKey: req => String(req.params.token ?? req.ip),
});

router.get('/:token', createReadLimiter(), getKiosk);
router.post('/:token/tickets', ticketGap, ticketPace, issueKioskTicket);

export default router;
