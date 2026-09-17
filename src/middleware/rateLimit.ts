import { Request, Response, NextFunction } from 'express';
import { getRedisClient, isRedisAvailable } from '../config/redis.config.js';
import { logSecurityEvent } from '../utils/security.js';
import { getClientIp } from '../utils/audit.js';

type RateLimitOptions = {
    windowMs: number;
    max: number;
    blockMs: number;
    keyPrefix: string;
    getKey?: (req: Request) => string;
    onLimit?: (req: Request) => void;
    skipFailedRequests?: boolean;
    skipSuccessfulRequests?: boolean;
};

type Bucket = {
    count: number;
    firstAt: number;
    blockedUntil?: number;
};

const memoryStore = new Map<string, Bucket>();
let lastCleanup = Date.now();
const CLEANUP_INTERVAL = 60000; // 1 minute
const MAX_MEMORY_STORE_SIZE = 50_000; // Hard cap to prevent OOM if Redis fails at scale

/**
 * Efficient cleanup that runs at most once per minute.
 * Also enforces a hard size cap by evicting oldest entries when full.
 */
const cleanupMemoryStore = (now: number, windowMs: number) => {
    // Enforce hard cap: evict oldest entries if over limit
    if (memoryStore.size >= MAX_MEMORY_STORE_SIZE) {
        let evicted = 0;
        const target = Math.floor(MAX_MEMORY_STORE_SIZE * 0.2); // evict 20%
        for (const key of memoryStore.keys()) {
            memoryStore.delete(key);
            if (++evicted >= target) break;
        }
    }

    if (now - lastCleanup < CLEANUP_INTERVAL) return;

    lastCleanup = now;
    for (const [key, bucket] of memoryStore.entries()) {
        const expired = now - bucket.firstAt > windowMs;
        const unblocked = !bucket.blockedUntil || now > bucket.blockedUntil;
        if (expired && unblocked) {
            memoryStore.delete(key);
        }
    }
};

/**
 * Redis-based rate limiting using sliding window algorithm
 * Falls back to memory if Redis is unavailable
 */
async function checkRateLimit(
    key: string,
    options: RateLimitOptions
): Promise<{ allowed: boolean; current: number; resetAt: number }> {
    const now = Date.now();

    // Try Redis first
    if (isRedisAvailable()) {
        try {
            const redis = getRedisClient();
            const windowStart = now - options.windowMs;

            // Check if blocked
            const blockedUntil = await redis.get(`${key}:blocked`);
            if (blockedUntil && parseInt(blockedUntil) > now) {
                return {
                    allowed: false,
                    current: options.max + 1,
                    resetAt: parseInt(blockedUntil)
                };
            }

            // Use Redis sorted set for sliding window
            const multi = redis.multi();

            // Remove old entries outside the window
            multi.zremrangebyscore(key, 0, windowStart);

            // Count requests in current window
            multi.zcard(key);

            // Add current request with timestamp as score
            multi.zadd(key, now, `${now}-${Math.random()}`);

            // Set expiry on the key
            multi.expire(key, Math.ceil(options.windowMs / 1000));

            const results = await multi.exec();

            if (!results) {
                throw new Error('Redis multi exec failed');
            }

            // Get count before adding current request
            const count = (results[1]?.[1] as number) || 0;

            if (count >= options.max) {
                // Block the user
                await redis.setex(
                    `${key}:blocked`,
                    Math.ceil(options.blockMs / 1000),
                    (now + options.blockMs).toString()
                );

                return {
                    allowed: false,
                    current: count + 1,
                    resetAt: now + options.blockMs
                };
            }

            return {
                allowed: true,
                current: count + 1,
                resetAt: now + options.windowMs
            };
        } catch (error) {
            console.error('[RateLimit] Redis error, falling back to memory:', error);
            // Fall through to memory store
        }
    }

    // Fallback to the memory store
    cleanupMemoryStore(now, options.windowMs);

    const bucket = memoryStore.get(key) || { count: 0, firstAt: now };

    if (bucket.blockedUntil && now < bucket.blockedUntil) {
        return {
            allowed: false,
            current: bucket.count,
            resetAt: bucket.blockedUntil
        };
    }

    if (now - bucket.firstAt > options.windowMs) {
        bucket.count = 0;
        bucket.firstAt = now;
    }

    bucket.count += 1;

    if (bucket.count > options.max) {
        bucket.blockedUntil = now + options.blockMs;
        memoryStore.set(key, bucket);

        return {
            allowed: false,
            current: bucket.count,
            resetAt: bucket.blockedUntil
        };
    }

    memoryStore.set(key, bucket);

    return {
        allowed: true,
        current: bucket.count,
        resetAt: now + options.windowMs
    };
}

export const createRateLimiter = (options: RateLimitOptions) => {
    return async (req: Request, res: Response, next: NextFunction) => {
        try {
            const baseKey = options.getKey ? options.getKey(req) : req.ip;
            const key = `ratelimit:${options.keyPrefix}:${baseKey}`;

            const result = await checkRateLimit(key, options);

            // Set a standard rate limit header
            res.setHeader('X-RateLimit-Limit', options.max.toString());
            res.setHeader('X-RateLimit-Remaining', Math.max(0, options.max - result.current).toString());
            res.setHeader('X-RateLimit-Reset', new Date(result.resetAt).toISOString());

            if (!result.allowed) {
                const waitSeconds = Math.ceil((result.resetAt - Date.now()) / 1000);
                const waitMinutes = Math.ceil(waitSeconds / 60);

                res.setHeader('Retry-After', waitSeconds.toString());

                options.onLimit?.(req);

                return res.status(429).json({
                    error: 'Too Many Requests',
                    message: `Rate limit exceeded. Please wait ${waitMinutes} ${waitMinutes === 1 ? 'minute' : 'minutes'} and try again.`,
                    retryAfter: waitSeconds,
                    resetAt: new Date(result.resetAt).toISOString()
                });
            }

            next();
        } catch (error) {
            console.error('[RateLimit] Unexpected error:', error);
            // On error, allow request through but log it
            next();
        }
    };
};

/**
 * Login rate limiter - balanced security with user-friendliness
 */
export const createLoginLimiter = () => createRateLimiter({
    windowMs: 10 * 60 * 1000, // 10-minute window
    max: 10, // 10 attempts per 10 minutes
    blockMs: 5 * 60 * 1000, // Block for 5 minutes (more reasonable)
    keyPrefix: 'login',
    getKey: req => {
        const phone = String(req.body?.phone || '').trim();
        const ip = req.ip || getClientIp(req);
        return `${ip}:${phone}`;
    },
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

/**
 * API rate limiter - general endpoint protection
 * Scaled for production with 100k+ users
 */
export const createApiLimiter = () => {
    const isTest = process.env.NODE_ENV === 'test';

    return createRateLimiter({
        windowMs: 60 * 1000, // 1-minute window
        max: isTest ? 10000 : 500, // 500 req/min in production, higher for unit tests
        blockMs: 60 * 1000, // Block for 1 minute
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
};

/**
 * Strict rate limiter for sensitive operations (password reset, etc)
 */
export const createStrictLimiter = () => createRateLimiter({
    windowMs: 60 * 60 * 1000, // 1-hour window
    max: 5, // Only 5 attempts per hour
    blockMs: 60 * 60 * 1000, // Block for 1 hour
    keyPrefix: 'strict',
    onLimit: req => {
        void logSecurityEvent({
            type: 'STRICT_RATE_LIMIT',
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
            path: req.originalUrl,
            method: req.method,
            message: 'Strict rate limit exceeded'
        });
    }
});

/**
 * Guards the endpoints that actually send an SMS.
 *
 * Keyed on the PHONE, not on ip:phone like the login limiter. Every SMS costs
 * money and lands on somebody's handset, so the two things worth stopping are a
 * cheap way to spend the SMS budget and a cheap way to bomb one number — and
 * both survive an IP change. Keying on the number is what an attacker cannot
 * rotate.
 *
 * Three in fifteen minutes covers a genuine retry after a delayed message; the
 * half-hour block makes a fourth pointless.
 */
export const createSmsLimiter = () => createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 3,
    blockMs: 30 * 60 * 1000,
    keyPrefix: 'sms-phone',
    getKey: req => String(req.body?.phone || '').trim() || getClientIp(req) || 'unknown',
    onLimit: req => {
        void logSecurityEvent({
            type: 'SMS_RATE_LIMIT',
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
            path: req.originalUrl,
            method: req.method,
            message: 'SMS rate limit exceeded for phone',
            meta: { phone: String(req.body?.phone || '') }
        });
    }
});

/**
 * A ceiling on SMS from one source, whatever numbers it asks for. The
 * phone-keyed limit above stops one number being hammered; this stops one
 * caller walking through many.
 */
export const createSmsSourceLimiter = () => createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 15,
    blockMs: 60 * 60 * 1000,
    keyPrefix: 'sms-source',
    getKey: req => getClientIp(req) || 'unknown',
    onLimit: req => {
        void logSecurityEvent({
            type: 'SMS_SOURCE_RATE_LIMIT',
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
            path: req.originalUrl,
            method: req.method,
            message: 'SMS source rate limit exceeded'
        });
    }
});

/**
 * Flexible rate limiter for read-heavy operations
 */
export const createReadLimiter = () => {
    const isTest = process.env.NODE_ENV === 'test';

    return createRateLimiter({
        windowMs: 60 * 1000, // 1 minute window
        max: isTest ? 20000 : 200, // 200 req/min for read operations, higher for unit tests
        blockMs: 30 * 1000, // Block for 30 seconds only
        keyPrefix: 'read',
        onLimit: req => {
            void logSecurityEvent({
                type: 'READ_RATE_LIMIT',
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                path: req.originalUrl,
                method: req.method,
                message: 'Read rate limit exceeded'
            });
        }
    });
};

/**
 * Clear rate limit for a specific key (useful for admin operations)
 */
export async function clearRateLimit(keyPrefix: string, identifier: string): Promise<boolean> {
    try {
        if (isRedisAvailable()) {
            const redis = getRedisClient();
            const key = `ratelimit:${keyPrefix}:${identifier}`;
            await redis.del(key, `${key}:blocked`);
            return true;
        } else {
            // Clear from memory store
            for (const key of memoryStore.keys()) {
                if (key.includes(identifier)) {
                    memoryStore.delete(key);
                }
            }
            return true;
        }
    } catch (error) {
        console.error('[RateLimit] Error clearing rate limit:', error);
        return false;
    }
}

/**
 * Booking rate limiter - prevents booking spam and system overload
 * Reasonable limits that don't impact legitimate users
 */
export const createBookingLimiter = () => createRateLimiter({
    windowMs: 60 * 1000, // 1-minute window
    max: 10, // 10 booking attempts per minute (more than enough for legitimate users)
    blockMs: 5 * 60 * 1000, // Block for 5 minutes
    keyPrefix: 'booking',
    getKey: req => {
        const userId = (req as any).user?.userId || req.ip;
        return userId;
    },
    onLimit: req => {
        void logSecurityEvent({
            type: 'BOOKING_RATE_LIMIT',
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
            path: req.originalUrl,
            method: req.method,
            message: 'Booking rate limit exceeded - possible spam or abuse',
            meta: { userId: (req as any).user?.userId }
        });
    }
});

/**
 * Get rate limit status for a key
 */
export async function getRateLimitStatus(keyPrefix: string, identifier: string): Promise<{
    current: number;
    limit: number;
    resetAt: Date | null;
} | null> {
    try {
        if (isRedisAvailable()) {
            const redis = getRedisClient();
            const key = `ratelimit:${keyPrefix}:${identifier}`;

            const count = await redis.zcard(key);
            const ttl = await redis.ttl(key);

            return {
                current: count,
                limit: 100, // Default, should be passed as param in real usage
                resetAt: ttl > 0 ? new Date(Date.now() + ttl * 1000) : null
            };
        }
        return null;
    } catch (error) {
        console.error('[RateLimit] Error getting rate limit status:', error);
        return null;
    }
}
