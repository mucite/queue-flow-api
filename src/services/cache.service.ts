import { getRedisClient } from '../config/redis.config.js';

/**
 * Redis Cache Service
 *
 * DESIGN PRINCIPLES:
 * 1. Correctness over speed - MongoDB is always the source of truth
 * 2. Aggressive invalidation - invalidate immediately on writes
 * 3. Short TTLs - prevent stale data from persisting
 * 4. Graceful degradation - fall back to MongoDB if Redis fails
 */

class CacheService {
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
                return cached ? JSON.parse(cached) : null;
            },
            null,
            'getServiceList'
        );
    }

    async setServiceList(key: string, data: any): Promise<void> {
        const TTL = 300;
        return this.safeExecute(
            async () => {
                await this.redis.setex(key, TTL, JSON.stringify(data));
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
                }
            },
            undefined,
            'invalidateServiceList'
        );
    }

    // ============================================================================
    // AVAILABILITY CACHE
    // TTL: 5 seconds (SHORT - booking availability changes frequently)
    // ============================================================================

    async getAvailability(serviceId: string, date: string): Promise<any | null> {
        const key = `availability:${serviceId}:${date}`;
        return this.safeExecute(
            async () => {
                const cached = await this.redis.get(key);
                return cached ? JSON.parse(cached) : null;
            },
            null,
            'getAvailability'
        );
    }

    async setAvailability(serviceId: string, date: string, slots: any[]): Promise<void> {
        const key = `availability:${serviceId}:${date}`;
        const TTL = 5;
        return this.safeExecute(
            async () => {
                await this.redis.setex(key, TTL, JSON.stringify(slots));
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
                    await this.redis.del(pattern);
                } else {
                    const keys = await this.redis.keys(pattern);
                    if (keys.length > 0) {
                        await this.redis.del(...keys);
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
    // ============================================================================

    async getCapacity(serviceId: string, date: string): Promise<number | null> {
        const key = `capacity:${serviceId}:${date}`;
        return this.safeExecute(
            async () => {
                const count = await this.redis.get(key);
                return count !== null ? parseInt(count) : null;
            },
            null,
            'getCapacity'
        );
    }

    async setCapacity(serviceId: string, date: string, count: number): Promise<void> {
        const key = `capacity:${serviceId}:${date}`;
        return this.safeExecute(
            async () => {
                const endOfDay = new Date(date);
                endOfDay.setHours(23, 59, 59, 999);
                const ttl = Math.floor((endOfDay.getTime() - Date.now()) / 1000) + 86400;

                if (ttl > 0) {
                    await this.redis.setex(key, ttl, count.toString());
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

                if (result === 1) {
                    const endOfDay = new Date(date);
                    endOfDay.setHours(23, 59, 59, 999);
                    const ttl = Math.floor((endOfDay.getTime() - Date.now()) / 1000) + 86400;
                    if (ttl > 0) {
                        await this.redis.expire(key, ttl);
                    }
                }

                return result;
            },
            null,
            'incrementCapacity'
        );
    }

    async decrementCapacity(serviceId: string, date: string): Promise<number | null> {
        const key = `capacity:${serviceId}:${date}`;
        return this.safeExecute(
            async () => this.redis.decr(key),
            null,
            'decrementCapacity'
        );
    }

    async resetCapacity(serviceId: string, date: string): Promise<void> {
        const key = `capacity:${serviceId}:${date}`;
        return this.safeExecute(
            async () => { await this.redis.del(key); },
            undefined,
            'resetCapacity'
        );
    }

    // ============================================================================
    // PROVIDER CACHE
    // TTL: 30 minutes
    // ============================================================================

    async getProvider(userId: string): Promise<any | null> {
        const key = `provider:${userId}`;
        return this.safeExecute(
            async () => {
                const cached = await this.redis.get(key);
                return cached ? JSON.parse(cached) : null;
            },
            null,
            'getProvider'
        );
    }

    async setProvider(userId: string, data: any): Promise<void> {
        const key = `provider:${userId}`;
        const TTL = 1800;
        return this.safeExecute(
            async () => {
                await this.redis.setex(key, TTL, JSON.stringify(data));
            },
            undefined,
            'setProvider'
        );
    }

    async invalidateProvider(userId: string): Promise<void> {
        const key = `provider:${userId}`;
        return this.safeExecute(
            async () => { await this.redis.del(key); },
            undefined,
            'invalidateProvider'
        );
    }

    // ============================================================================
    // GENERIC CACHE OPERATIONS
    // ============================================================================

    async get(key: string): Promise<any | null> {
        return this.safeExecute(
            async () => {
                const cached = await this.redis.get(key);
                return cached ? JSON.parse(cached) : null;
            },
            null,
            'get'
        );
    }

    async set(key: string, data: any, ttl: number = 300): Promise<void> {
        return this.safeExecute(
            async () => {
                await this.redis.setex(key, ttl, JSON.stringify(data));
            },
            undefined,
            'set'
        );
    }

    async del(key: string): Promise<void> {
        return this.safeExecute(
            async () => { await this.redis.del(key); },
            undefined,
            'del'
        );
    }

    // ============================================================================
    // UTILITY METHODS
    // ============================================================================

    async clearAll(): Promise<void> {
        return this.safeExecute(
            async () => { await this.redis.flushdb(); },
            undefined,
            'clearAll'
        );
    }

    async getStats(): Promise<any> {
        return this.safeExecute(
            async () => this.redis.info('stats'),
            { error: 'Redis unavailable' },
            'getStats'
        );
    }

    async healthCheck(): Promise<boolean> {
        try {
            this.connectionChecked = false;
            await this.checkRedisConnection();
            return this.isRedisAvailable;
        } catch (error) {
            this.isRedisAvailable = false;
            return false;
        }
    }

    // ── USER STATUS CACHE ────────────────────────────────────────────────────────────────────
    // Caches user active/role/deletedAt status to avoid a DB hit on every authenticated request.
    // TTL: 60 seconds — short enough that deactivations take effect quickly.

    async getUserStatus(userId: string): Promise<{ isActive: boolean; role: string; deletedAt: Date | null; passwordChangedAt?: Date | null; mustChangePassword?: boolean } | null> {
        const key = `user:${userId}:status`;
        return this.safeExecute(
            async () => {
                const cached = await this.redis.get(key);
                return cached ? JSON.parse(cached) : null;
            },
            null,
            'getUserStatus'
        );
    }

    async setUserStatus(userId: string, data: { isActive: boolean; role: string; deletedAt: Date | null; passwordChangedAt?: Date | null; mustChangePassword?: boolean }): Promise<void> {
        const key = `user:${userId}:status`;
        return this.safeExecute(
            async () => { await this.redis.setex(key, 60, JSON.stringify(data)); },
            undefined,
            'setUserStatus'
        );
    }

    async invalidateUserStatus(userId: string): Promise<void> {
        const key = `user:${userId}:status`;
        return this.safeExecute(
            async () => { await this.redis.del(key); },
            undefined,
            'invalidateUserStatus'
        );
    }

    // ── JWT Token Blacklist ──────────────────────────────────────────────────────────────────
    // On logout, the token is blacklisted for its remaining TTL so it can't be replayed
    // even if extracted from a cookie or Bearer header.

    async blacklistToken(tokenHash: string, ttlSeconds: number): Promise<void> {
        return this.safeExecute(
            async () => { await this.redis.setex(`bl:${tokenHash}`, ttlSeconds, '1'); },
            undefined,
            'blacklistToken'
        );
    }

    async isTokenBlacklisted(tokenHash: string): Promise<boolean> {
        return this.safeExecute(
            async () => {
                const val = await this.redis.get(`bl:${tokenHash}`);
                return val === '1';
            },
            false, // Graceful degradation: if Redis is down, allow the token (availability over security)
            'isTokenBlacklisted'
        );
    }
}

// Export singleton instance
export const cacheService = new CacheService();