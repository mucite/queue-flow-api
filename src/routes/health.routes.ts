import {Request, Response, Router} from 'express';
import mongoose from 'mongoose';
import {checkRedisHealth} from '../config/redis.config.js';
import {getRateLimitStatus} from '../middleware/rateLimit.js';

const router = Router();

/**
 * Root health check endpoint
 * GET/HEAD /api/health
 */
router.get('/', (_req: Request, res: Response) => {
    res.status(200).json({
        status: 'ok',
        timestamp: new Date().toISOString()
    });
});

/**
 * Comprehensive health check endpoint
 * GET /api/health/detailed
 */
router.get('/detailed', async (req: Request, res: Response) => {
    try {
        const health: any = {
            status: 'healthy',
            timestamp: new Date().toISOString(),
            uptime: process.uptime(),
            environment: process.env.NODE_ENV || 'development',
            services: {}
        };

        // Check MongoDB
        const mongoStatus = mongoose.connection.readyState;
        health.services.mongodb = {
            status: mongoStatus === 1 ? 'healthy' : 'unhealthy',
            state: ['disconnected', 'connected', 'connecting', 'disconnecting'][mongoStatus],
            poolSize: (mongoose.connection as any).options?.maxPoolSize || 'unknown'
        };

        // Check Redis
        health.services.redis = await checkRedisHealth();

        // System info
        health.system = {
            nodeVersion: process.version,
            platform: process.platform,
            memory: {
                used: `${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)}MB`,
                total: `${Math.round(process.memoryUsage().heapTotal / 1024 / 1024)}MB`
            },
            cpu: process.cpuUsage()
        };

        // Determine overall status
        if (health.services.mongodb.status !== 'healthy') {
            health.status = 'unhealthy';
        } else if (health.services.redis.status === 'unhealthy') {
            health.status = 'degraded';
            health.warnings = ['Redis unavailable - using in-memory rate limiting fallback'];
        }

        const statusCode = health.status === 'healthy' ? 200 : health.status === 'degraded' ? 200 : 503;
        res.status(statusCode).json(health);
    } catch (error) {
        res.status(503).json({
            status: 'unhealthy',
            error: error instanceof Error ? error.message : 'Unknown error',
            timestamp: new Date().toISOString()
        });
    }
});

/**
 * Rate limit status endpoint
 * GET /api/health/rate-limit?identifier=<ip>
 */
router.get('/rate-limit', async (req: Request, res: Response) => {
    try {
        const identifier = (req.query.identifier as string) || req.ip || 'unknown';
        const keyPrefix = (req.query.prefix as string) || 'api';

        const status = await getRateLimitStatus(keyPrefix, identifier);

        if (!status) {
            return res.status(503).json({
                error: 'Rate limit status unavailable - Redis not connected'
            });
        }

        res.json({
            identifier,
            keyPrefix,
            ...status
        });
    } catch (error) {
        res.status(500).json({
            error: error instanceof Error ? error.message : 'Unknown error'
        });
    }
});

/**
 * Liveness probe (simple ping)
 * GET /api/health/live
 */
router.get('/live', (_req: Request, res: Response) => {
    res.status(200).json({ status: 'alive', timestamp: new Date().toISOString() });
});

/**
 * Readiness probe (checks critical services)
 * GET /api/health/ready
 */
router.get('/ready', async (_req: Request, res: Response) => {
    const mongoReady = mongoose.connection.readyState === 1;

    if (mongoReady) {
        res.status(200).json({
            status: 'ready',
            timestamp: new Date().toISOString()
        });
    } else {
        res.status(503).json({
            status: 'not ready',
            reason: 'MongoDB not connected',
            timestamp: new Date().toISOString()
        });
    }
});

export default router;