import { getRedisClient, isRedisAvailable } from '../config/redis.config.js';

const memoryCache = new Map<string, { value: any; expiresAt: number }>();

export const CACHE_NAMESPACES = {
  SUBSCRIPTION: 'sub:',
  PROVIDER_USAGE: 'usage:',
  PROVIDER_STATUS: 'status:',
  SERVICE_PROVIDER: 'svc-prov:',
  SERVICE_LIST: 'svc-list:',
  APPOINTMENT_COUNT: 'appt-count:',
  STAFF_COUNT: 'staff-count:'
};

export class CacheService {
  private redis = getRedisClient();

  async get<T>(key: string): Promise<T | null> {
    try {
      if (isRedisAvailable()) {
        const value = await this.redis.get(key);
        return value ? JSON.parse(value) : null;
      }
    } catch (error) {
      console.error(`[Cache] Redis GET error for ${key}:`, error);
    }
    return this.getFromMemory<T>(key);
  }

  async set(key: string, value: any, options: { ttl?: number } = {}): Promise<void> {
    try {
      if (isRedisAvailable()) {
        const serialized = JSON.stringify(value);
        if (options.ttl) {
          await this.redis.setex(key, options.ttl, serialized);
        } else {
          await this.redis.set(key, serialized);
        }
        return;
      }
    } catch (error) {
      console.error(`[Cache] Redis SET error for ${key}:`, error);
    }
    this.setInMemory(key, value, options.ttl);
  }

  async delete(key: string): Promise<void> {
    try {
      if (isRedisAvailable()) {
        await this.redis.del(key);
      }
    } catch (error) {
      console.error(`[Cache] Redis DEL error for ${key}:`, error);
    }
    memoryCache.delete(key);
  }

  async deletePattern(pattern: string): Promise<void> {
    try {
      if (isRedisAvailable()) {
        const keys = await this.redis.keys(pattern);
        if (keys.length > 0) {
          await this.redis.del(...keys);
        }
      }
    } catch (error) {
      console.error(`[Cache] Redis DEL pattern error:`, error);
    }
    for (const key of memoryCache.keys()) {
      if (this.matchesPattern(key, pattern)) {
        memoryCache.delete(key);
      }
    }
  }

  private getFromMemory<T>(key: string): T | null {
    const entry = memoryCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      memoryCache.delete(key);
      return null;
    }
    return entry.value;
  }

  private setInMemory(key: string, value: any, ttl?: number): void {
    const expiresAt = ttl ? Date.now() + (ttl * 1000) : Infinity;
    memoryCache.set(key, { value, expiresAt });
  }

  private matchesPattern(key: string, pattern: string): boolean {
    const regex = new RegExp('^' + pattern.replace(/\*/g, '.*') + '$');
    return regex.test(key);
  }
}

export const cache = new CacheService();
