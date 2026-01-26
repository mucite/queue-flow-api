interface CachedStatus {
    hasUnpaid: boolean;
    hasOverdue: boolean;
    expiresAt: number;
}

const cache = new Map<string, CachedStatus>();

// Cache TTL - configurable via environment, default 2 minutes
const CACHE_TTL_MS = parseInt(process.env.PROVIDER_CACHE_TTL_MS || '120000', 10);

// Allow disabling cache via environment variable for troubleshooting
const CACHE_ENABLED = process.env.DISABLE_PROVIDER_CACHE !== 'true';

/**
 * Get cached provider payment status
 * @param userId - Provider user ID
 * @returns Cached status or null if not cached, expired, or cache disabled
 */
export function getProviderStatus(userId: string): CachedStatus | null {
    if (!CACHE_ENABLED) return null;

    const entry = cache.get(userId);
    if (!entry || Date.now() > entry.expiresAt) {
        cache.delete(userId);
        return null;
    }
    return entry;
}

/**
 * Cache provider payment status
 * @param userId - Provider user ID
 * @param hasUnpaid - Has pending or declined invoices
 * @param hasOverdue - Has overdue invoices (14+ days)
 */
export function setProviderStatus(userId: string, hasUnpaid: boolean, hasOverdue: boolean): void {
    if (!CACHE_ENABLED) return;

    cache.set(userId, {
        hasUnpaid,
        hasOverdue,
        expiresAt: Date.now() + CACHE_TTL_MS
    });
}

/**
 * Invalidate cached provider status (call after payment/subscription updates)
 * @param userId - Provider user ID
 */
export function invalidateProviderStatus(userId: string): void {
    cache.delete(userId);
}

/**
 * Clear all cached provider statuses (useful for testing or maintenance)
 */
export function clearAllProviderStatuses(): void {
    cache.clear();
}
