import { Request, Response, NextFunction } from 'express';
import { cacheService } from '../services/cache.service.js';
import crypto from 'crypto';

/**
 * Response Caching Middleware
 *
 * Caches entire HTTP responses in Redis for ultra-fast repeated requests
 * Perfect for GET endpoints that don't change frequently
 */

export interface CacheOptions {
    ttl?: number; // Time to live in seconds
    keyPrefix?: string; // Prefix for cache keys
    varyBy?: string[]; // Request properties to include in cache key (e.g., ['userId', 'role'])
}

export function cacheResponse(options: CacheOptions = {}) {
    const {
        ttl = 60, // Default 1 minute
        keyPrefix = 'response',
        varyBy = []
    } = options;

    return async (req: Request, res: Response, next: NextFunction) => {
        // Only cache GET requests
        if (req.method !== 'GET') {
            return next();
        }

        // Generate cache key based on URL and vary parameters
        const cacheKey = generateCacheKey(req, keyPrefix, varyBy);

        try {
            // Try to get cached response
            const cached = await cacheService.get(cacheKey);

            if (cached) {
                // Cache hit! Return cached response
                return res
                    .set('X-Cache', 'HIT')
                    .set('X-Cache-Key', cacheKey)
                    .status(cached.status || 200)
                    .json(cached.data);
            }

            // Cache miss - intercept response
            const originalJson = res.json.bind(res);
            res.json = function (data: any) {
                // Cache the response
                cacheService.set(cacheKey, {
                    status: res.statusCode,
                    data
                }, ttl).catch(console.error);

                // Send response with cache miss header
                res.set('X-Cache', 'MISS');
                res.set('X-Cache-Key', cacheKey);
                return originalJson(data);
            };

            next();
        } catch (error) {
            console.error('[ResponseCache] Error:', error);
            next(); // Continue without caching on error
        }
    };
}

/**
 * Generate consistent cache key from request
 */
function generateCacheKey(req: Request, prefix: string, varyBy: string[]): string {
    const parts = [prefix, req.path];

    // Add query parameters
    if (Object.keys(req.query).length > 0) {
        const sortedQuery = Object.keys(req.query)
            .sort()
            .map(k => `${k}=${req.query[k]}`)
            .join('&');
        parts.push(sortedQuery);
    }

    // Add vary parameters (e.g., userId, role)
    for (const key of varyBy) {
        const value = (req as any)[key] || (req as any).user?.[key];
        if (value) {
            parts.push(`${key}:${value}`);
        }
    }

    // Hash long keys to keep Redis keys manageable
    const fullKey = parts.join(':');
    if (fullKey.length > 100) {
        const hash = crypto.createHash('md5').update(fullKey).digest('hex');
        return `${prefix}:${hash}`;
    }

    return fullKey;
}

/**
 * Middleware to invalidate response cache
 * Use this after POST/PUT/DELETE operations
 */
export function invalidateCache(pattern: string) {
    return async (req: Request, res: Response, next: NextFunction) => {
        res.on('finish', () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
                // Only invalidate on successful responses
                cacheService.del(pattern).catch(console.error);
            }
        });
        next();
    };
}

/**
 * Invalidate multiple cache patterns after successful writes
 * Use this to clear multiple caches at once
 */
export function invalidateCaches(...patterns: string[]) {
    return async (req: Request, res: Response, next: NextFunction) => {
        res.on('finish', async () => {
            // Only invalidate on successful responses (2xx status codes)
            if (res.statusCode >= 200 && res.statusCode < 300) {
                for (const pattern of patterns) {
                    try {
                        await cacheService.del(pattern);
                        console.log(`[Cache Invalidated] ${pattern}`);
                    } catch (error) {
                        console.error(`[Cache Invalidation Failed] ${pattern}:`, error);
                    }
                }
            }
        });
        next();
    };
}

/**
 * Pre-configured cache strategies for common endpoints
 */
export const cacheStrategies = {
    // Very fast changing data - 5 seconds
    realtime: { ttl: 5, keyPrefix: 'realtime' },

    // Fast changing data - 30 seconds
    dynamic: { ttl: 30, keyPrefix: 'dynamic' },

    // Moderate changing data - 5 minutes
    standard: { ttl: 300, keyPrefix: 'standard' },

    // Slow changing data - 30 minutes
    static: { ttl: 1800, keyPrefix: 'static' },

    // Rarely changing data - 1 hour
    longTerm: { ttl: 3600, keyPrefix: 'longterm' },
};