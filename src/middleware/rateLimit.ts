import { Request, Response, NextFunction } from 'express';
import { logSecurityEvent } from '../utils/security';
import { getClientIp } from '../utils/audit';

type RateLimitOptions = {
    windowMs: number;
    max: number;
    blockMs: number;
    keyPrefix: string;
    getKey?: (req: Request) => string;
    onLimit?: (req: Request) => void;
};

type Bucket = {
    count: number;
    firstAt: number;
    blockedUntil?: number;
};

const buckets = new Map<string, Bucket>();

const cleanup = (now: number, windowMs: number) => {
    for (const [key, bucket] of buckets.entries()) {
        const expired = now - bucket.firstAt > windowMs;
        const unblocked = !bucket.blockedUntil || now > bucket.blockedUntil;
        if (expired && unblocked) {
            buckets.delete(key);
        }
    }
};

export const createRateLimiter = (options: RateLimitOptions) => {
    return async (req: Request, res: Response, next: NextFunction) => {
        const now = Date.now();
        cleanup(now, options.windowMs);
        const baseKey = options.getKey ? options.getKey(req) : req.ip;
        const key = `${options.keyPrefix}:${baseKey}`;
        const bucket = buckets.get(key) || { count: 0, firstAt: now };

        if (bucket.blockedUntil && now < bucket.blockedUntil) {
            const waitSeconds = Math.ceil((bucket.blockedUntil - now) / 1000);
            const waitMinutes = Math.ceil(waitSeconds / 60);
            return res.status(429).json({
                message: `Too many requests. Please wait ${waitMinutes} ${waitMinutes === 1 ? 'minute' : 'minutes'} and try again.`,
                retryAfter: waitSeconds,
                blockedUntil: bucket.blockedUntil
            });
        }

        if (now - bucket.firstAt > options.windowMs) {
            bucket.count = 0;
            bucket.firstAt = now;
        }

        bucket.count += 1;
        if (bucket.count > options.max) {
            bucket.blockedUntil = now + options.blockMs;
            buckets.set(key, bucket);
            options.onLimit?.(req);
            const waitSeconds = Math.ceil(options.blockMs / 1000);
            const waitMinutes = Math.ceil(waitSeconds / 60);
            return res.status(429).json({
                message: `Too many requests. Please wait ${waitMinutes} ${waitMinutes === 1 ? 'minute' : 'minutes'} and try again.`,
                retryAfter: waitSeconds,
                blockedUntil: bucket.blockedUntil
            });
        }

        buckets.set(key, bucket);
        next();
    };
};

export const createLoginLimiter = () => createRateLimiter({
    windowMs: 15 * 60 * 1000, // 15 minute window
    max: 8, // Allow 8 attempts in 15 minutes (reasonable for users who forget password)
    blockMs: 2 * 60 * 1000, // Block for 2 minutes (fair, not too harsh)
    keyPrefix: 'login',
    getKey: req => `${req.ip}:${String(req.body?.phone || '').trim()}`,
    onLimit: req => {
        void logSecurityEvent({
            type: 'LOGIN_RATE_LIMIT',
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
            path: req.originalUrl,
            method: req.method,
            message: 'Login rate limit exceeded',
            meta: { phone: String(req.body?.phone || '') }
        });
    }
});

export const createApiLimiter = () => createRateLimiter({
    windowMs: 5 * 60 * 1000,
    max: 300,
    blockMs: 5 * 60 * 1000,
    keyPrefix: 'api',
    onLimit: req => {
        void logSecurityEvent({
            type: 'API_RATE_LIMIT',
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
            path: req.originalUrl,
            method: req.method,
            message: 'API rate limit exceeded'
        });
    }
});
