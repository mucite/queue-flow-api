/**
 * Provider Status Cache
 * Redis-backed cache for provider payment status with in-memory fallback
 */

import { cache, CACHE_NAMESPACES } from './cache.js';

interface CachedStatus {
    hasUnpaid: boolean;
    hasOverdue: boolean;
}

// Cache TTL - configurable via environment, default 2 minutes
const CACHE_TTL_SECONDS = parseInt(process.env.PROVIDER_CACHE_TTL_MS || '120000', 10) / 1000;

// Allow disabling cache via environment variable for troubleshooting
const CACHE_ENABLED = process.env.DISABLE_PROVIDER_CACHE !== 'true';

/**
 * Get cached provider payment status
 * @param userId - Provider user ID
 * @returns Cached status or null if not cached, expired, or cache disabled
 */
export async function getProviderStatus(userId: string): Promise<CachedStatus | null> {
    if (!CACHE_ENABLED) return null;
    return await cache.get<CachedStatus>(`${CACHE_NAMESPACES.PROVIDER_STATUS}${userId}`);
}

/**
 * Cache provider payment status
 * @param userId - Provider user ID
 * @param hasUnpaid - Has pending or declined invoices
 * @param hasOverdue - Has overdue invoices (14+ days)
 */
export async function setProviderStatus(userId: string, hasUnpaid: boolean, hasOverdue: boolean): Promise<void> {
    if (!CACHE_ENABLED) return;

    await cache.set(
        `${CACHE_NAMESPACES.PROVIDER_STATUS}${userId}`,
        { hasUnpaid, hasOverdue },
        { ttl: CACHE_TTL_SECONDS }
    );
}

/**
 * Invalidate cached provider status (call after payment/subscription updates)
 * @param userId - Provider user ID
 */
export async function invalidateProviderStatus(userId: string): Promise<void> {
    await cache.delete(`${CACHE_NAMESPACES.PROVIDER_STATUS}${userId}`);
}

/**
 * Clear all cached provider statuses (useful for testing or maintenance)
 */
export async function clearAllProviderStatuses(): Promise<void> {
    await cache.deletePattern(`${CACHE_NAMESPACES.PROVIDER_STATUS}*`);
}
