import { Router, Request, Response } from 'express';
import authenticate from '../middleware/auth.js';
import authorize from '../middleware/role.js';
import { clearRateLimit, getRateLimitStatus } from '../middleware/rateLimit.js';
import { flushRateLimitKeys, checkRedisHealth } from '../config/redis.config.js';

const router = Router();

/**
 * Clear rate limit for a specific user/IP
 * POST /api/admin/rate-limit/clear
 * Body: { identifier: string, keyPrefix?: string }
 */
router.post('/clear', authenticate, authorize('admin'), async (req: Request, res: Response) => {
    try {
        const { identifier, keyPrefix = 'api' } = req.body;

        if (!identifier) {
            return res.status(400).json({ error: 'identifier is required' });
        }

        const success = await clearRateLimit(keyPrefix, identifier);

        if (success) {
            res.json({
                message: 'Rate limit cleared successfully',
                identifier,
                keyPrefix
            });
        } else {
            res.status(500).json({ error: 'Failed to clear rate limit' });
        }
    } catch (error) {
        res.status(500).json({
            error: error instanceof Error ? error.message : 'Unknown error'
        });
    }
});

/**
 * Get rate limit status for a user/IP
 * GET /api/admin/rate-limit/status?identifier=<ip>&prefix=<prefix>
 */
router.get('/status', authenticate, authorize('admin'), async (req: Request, res: Response) => {
    try {
        const { identifier, prefix = 'api' } = req.query;

        if (!identifier || typeof identifier !== 'string') {
            return res.status(400).json({ error: 'identifier query parameter is required' });
        }

        const status = await getRateLimitStatus(prefix as string, identifier);

        if (!status) {
            return res.status(503).json({
                error: 'Rate limit status unavailable - Redis not connected'
            });
        }

        res.json({
            identifier,
            keyPrefix: prefix,
            ...status
        });
    } catch (error) {
        res.status(500).json({
            error: error instanceof Error ? error.message : 'Unknown error'
        });
    }
});

/**
 * Flush all rate limit keys (dangerous - use with caution)
 * POST /api/admin/rate-limit/flush-all
 */
router.post('/flush-all', authenticate, authorize('admin'), async (req: Request, res: Response) => {
    try {
        const count = await flushRateLimitKeys();

        res.json({
            message: `Flushed ${count} rate limit keys`,
            count
        });
    } catch (error) {
        res.status(500).json({
            error: error instanceof Error ? error.message : 'Unknown error'
        });
    }
});

/**
 * Get Redis health status
 * GET /api/admin/rate-limit/redis-health
 */
router.get('/redis-health', authenticate, authorize('admin'), async (req: Request, res: Response) => {
    try {
        const health = await checkRedisHealth();
        res.json(health);
    } catch (error) {
        res.status(500).json({
            error: error instanceof Error ? error.message : 'Unknown error'
        });
    }
});

export default router;