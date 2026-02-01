import { getRedisClient } from '../config/redis.config.js';

/**
 * Redis Cache Service
 *
 * DESIGN PRINCIPLES:
 * 1. Correctness over speed - MongoDB is always the source of truth
 * 2. Aggressive invalidation - invalidate immediately on writes
 * 3. Short TTLs - prevent stale data from persisting
 * 4. Graceful degradation - fall back to MongoDB if Redis fails
 * 5. Monitoring - log cache operations for visibility
 */

export class CacheService {
    private redis = getRedisClient();
    private isRedisAvailable = false;
    private connectionChecked = false;

    /**
     * Check if Redis is available
     * Only checks once, then caches the result
     */
    private async checkRedisConnection(): Promise<void> {
        if (this.connectionChecked) {
            return;
        }

        try {
            // Check if Redis is already connected
            if (this.redis.status === 'ready') {
                this.isRedisAvailable = true;
                this.connectionChecked = true;
                return;
            }

            await this.redis.ping();
            this.isRedisAvailable = true;
            this.connectionChecked = true;
        } catch (error) {
            console.warn('[Cache] Redis unavailable, using MongoDB only:', error);
            this.isRedisAvailable = false;
            this.connectionChecked = true;
        }
    }

    /**
     * Safe wrapper for cache operations with fallback
     */
    private async safeExecute<T>(
        operation: () => Promise<T>,
        fallback: T,
        operationName: string
    ): Promise<T> {
        // Check connection on first use
        if (!this.connectionChecked) {
            await this.checkRedisConnection();
        }

        if (!this.isRedisAvailable) {
            return fallback;
        }

        try {
            return await operation();
        } catch (error) {
            console.warn(`[Cache] ${operationName} failed, falling back:`, error);
            this.isRedisAvailable = false;
            this.connectionChecked = false;
            // Attempt to reconnect on next operation
            setTimeout(() => this.checkRedisConnection(), 5000);
            return fallback;
        }
    }

    // ============================================================================
    // SERVICE LISTING CACHE
    // TTL: 5 minutes (safe for relatively static service data)
    // ============================================================================

    async getServiceList(key: string): Promise<any | null> {
        return this.safeExecute(
            async () => {
                const cached = await this.redis.get(key);
                if (cached) {
                    console.log(`[Cache HIT] Service list: ${key}`);
                    return JSON.parse(cached);
                }
                console.log(`[Cache MISS] Service list: ${key}`);
                return null;
            },
            null,
            'getServiceList'
        );
    }

    async setServiceList(key: string, data: any): Promise<void> {
        const TTL = 300; // 5 minutes - services don't change frequently
        return this.safeExecute(
            async () => {
                await this.redis.setex(key, TTL, JSON.stringify(data));
                console.log(`[Cache SET] Service list: ${key} (TTL: ${TTL}s)`);
            },
            undefined,
            'setServiceList'
        );
    }

    async invalidateServiceList(pattern: string = 'services:list:*'): Promise<void> {
        return this.safeExecute(
            async () => {
                const keys = await this.redis.keys(pattern);
                if (keys.length > 0) {
                    await this.redis.del(...keys);
                    console.log(`[Cache INVALIDATE] Deleted ${keys.length} service list keys`);
                }
            },
            undefined,
            'invalidateServiceList'
        );
    }

    // ============================================================================
    // AVAILABILITY CACHE
    // TTL: 2 minutes (SHORT - booking availability changes frequently)
    // Invalidated immediately on any booking/cancellation
    // ============================================================================

    async getAvailability(serviceId: string, date: string): Promise<any | null> {
        const key = `availability:${serviceId}:${date}`;
        return this.safeExecute(
            async () => {
                const cached = await this.redis.get(key);
                if (cached) {
                    console.log(`[Cache HIT] Availability: ${key}`);
                    return JSON.parse(cached);
                }
                console.log(`[Cache MISS] Availability: ${key}`);
                return null;
            },
            null,
            'getAvailability'
        );
    }

    async setAvailability(serviceId: string, date: string, slots: any[]): Promise<void> {
        const key = `availability:${serviceId}:${date}`;
        const TTL = 120; // 2 minutes - AGGRESSIVE SHORT TTL for booking data
        return this.safeExecute(
            async () => {
                await this.redis.setex(key, TTL, JSON.stringify(slots));
                console.log(`[Cache SET] Availability: ${key} (TTL: ${TTL}s)`);
            },
            undefined,
            'setAvailability'
        );
    }

    async invalidateAvailability(serviceId: string, date?: string): Promise<void> {
        const pattern = date
            ? `availability:${serviceId}:${date}`
            : `availability:${serviceId}:*`;

        return this.safeExecute(
            async () => {
                if (date) {
                    // Single key deletion
                    await this.redis.del(pattern);
                    console.log(`[Cache INVALIDATE] Availability: ${pattern}`);
                } else {
                    // Pattern deletion for all dates
                    const keys = await this.redis.keys(pattern);
                    if (keys.length > 0) {
                        await this.redis.del(...keys);
                        console.log(`[Cache INVALIDATE] Deleted ${keys.length} availability keys for service ${serviceId}`);
                    }
                }
            },
            undefined,
            'invalidateAvailability'
        );
    }

    // ============================================================================
    // DAILY CAPACITY COUNTERS
    // Atomic operations to prevent race conditions
    // Critical for booking flow - must be accurate
    // ============================================================================

    async getCapacity(serviceId: string, date: string): Promise<number | null> {
        const key = `capacity:${serviceId}:${date}`;
        return this.safeExecute(
            async () => {
                const count = await this.redis.get(key);
                if (count !== null) {
                    console.log(`[Cache HIT] Capacity: ${key} = ${count}`);
                    return parseInt(count);
                }
                console.log(`[Cache MISS] Capacity: ${key}`);
                return null;
            },
            null,
            'getCapacity'
        );
    }

    async setCapacity(serviceId: string, date: string, count: number): Promise<void> {
        const key = `capacity:${serviceId}:${date}`;
        return this.safeExecute(
            async () => {
                // Calculate TTL: end of day + 1 day buffer
                const endOfDay = new Date(date);
                endOfDay.setHours(23, 59, 59, 999);
                const ttl = Math.floor((endOfDay.getTime() - Date.now()) / 1000) + 86400;

                if (ttl > 0) {
                    await this.redis.setex(key, ttl, count.toString());
                    console.log(`[Cache SET] Capacity: ${key} = ${count} (TTL: ${ttl}s)`);
                }
            },
            undefined,
            'setCapacity'
        );
    }

    async incrementCapacity(serviceId: string, date: string): Promise<number | null> {
        const key = `capacity:${serviceId}:${date}`;
        return this.safeExecute(
            async () => {
                const result = await this.redis.incr(key);

                // Set expiry if this is the first increment
                if (result === 1) {
                    const endOfDay = new Date(date);
                    endOfDay.setHours(23, 59, 59, 999);
                    const ttl = Math.floor((endOfDay.getTime() - Date.now()) / 1000) + 86400;
                    if (ttl > 0) {
                        await this.redis.expire(key, ttl);
                    }
                }

                console.log(`[Cache INCR] Capacity: ${key} -> ${result}`);
                return result;
            },
            null,
            'incrementCapacity'
        );
    }

    async decrementCapacity(serviceId: string, date: string): Promise<number | null> {
        const key = `capacity:${serviceId}:${date}`;
        return this.safeExecute(
            async () => {
                const result = await this.redis.decr(key);
                console.log(`[Cache DECR] Capacity: ${key} -> ${result}`);
                return result;
            },
            null,
            'decrementCapacity'
        );
    }

    /**
     * Reset capacity cache for a specific date
     * Called when we need to force recalculation from MongoDB
     */
    async resetCapacity(serviceId: string, date: string): Promise<void> {
        const key = `capacity:${serviceId}:${date}`;
        return this.safeExecute(
            async () => {
                await this.redis.del(key);
                console.log(`[Cache RESET] Capacity: ${key}`);
            },
            undefined,
            'resetCapacity'
        );
    }

    // ============================================================================
    // PROVIDER CACHE
    // TTL: 30 minutes (profile data changes infrequently)
    // ============================================================================

    async getProvider(userId: string): Promise<any | null> {
        const key = `provider:${userId}`;
        return this.safeExecute(
            async () => {
                const cached = await this.redis.get(key);
                if (cached) {
                    console.log(`[Cache HIT] Provider: ${key}`);
                    return JSON.parse(cached);
                }
                console.log(`[Cache MISS] Provider: ${key}`);
                return null;
            },
            null,
            'getProvider'
        );
    }

    async setProvider(userId: string, data: any): Promise<void> {
        const key = `provider:${userId}`;
        const TTL = 1800; // 30 minutes
        return this.safeExecute(
            async () => {
                await this.redis.setex(key, TTL, JSON.stringify(data));
                console.log(`[Cache SET] Provider: ${key} (TTL: ${TTL}s)`);
            },
            undefined,
            'setProvider'
        );
    }

    async invalidateProvider(userId: string): Promise<void> {
        const key = `provider:${userId}`;
        return this.safeExecute(
            async () => {
                await this.redis.del(key);
                console.log(`[Cache INVALIDATE] Provider: ${key}`);
            },
            undefined,
            'invalidateProvider'
        );
    }

    // ============================================================================
    // GENERIC CACHE OPERATIONS
    // ============================================================================

    /**
     * Generic get operation for any JSON-serializable data
     */
    async get(key: string): Promise<any | null> {
        return this.safeExecute(
            async () => {
                const cached = await this.redis.get(key);
                if (cached) {
                    console.log(`[Cache HIT] Generic: ${key}`);
                    return JSON.parse(cached);
                }
                console.log(`[Cache MISS] Generic: ${key}`);
                return null;
            },
            null,
            'get'
        );
    }

    /**
     * Generic set operation for any JSON-serializable data
     */
    async set(key: string, data: any, ttl: number = 300): Promise<void> {
        return this.safeExecute(
            async () => {
                await this.redis.setex(key, ttl, JSON.stringify(data));
                console.log(`[Cache SET] Generic: ${key} (TTL: ${ttl}s)`);
            },
            undefined,
            'set'
        );
    }

    /**
     * Generic delete operation
     */
    async del(key: string): Promise<void> {
        return this.safeExecute(
            async () => {
                await this.redis.del(key);
                console.log(`[Cache DEL] Generic: ${key}`);
            },
            undefined,
            'del'
        );
    }

    // ============================================================================
    // UTILITY METHODS
    // ============================================================================

    /**
     * Clear all cache (use with caution!)
     */
    async clearAll(): Promise<void> {
        return this.safeExecute(
            async () => {
                await this.redis.flushdb();
                console.log('[Cache] Cleared all cache');
            },
            undefined,
            'clearAll'
        );
    }

    /**
     * Get cache statistics
     */
    async getStats(): Promise<any> {
        return this.safeExecute(
            async () => {
                const info = await this.redis.info('stats');
                return info;
            },
            { error: 'Redis unavailable' },
            'getStats'
        );
    }

    /**
     * Check if Redis is healthy
     */
    async healthCheck(): Promise<boolean> {
        try {
            // Force a fresh check
            this.connectionChecked = false;
            await this.checkRedisConnection();
            return this.isRedisAvailable;
        } catch (error) {
            this.isRedisAvailable = false;
            return false;
        }
    }
}

// Export singleton instance
export const cacheService = new CacheService();