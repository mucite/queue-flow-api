/**
 * Provider Status Cache
 * Redis-backed cache for provider payment status with in-memory fallback
 */

import { cache, CACHE_NAMESPACES } from './cache.js';

/**
 * Invalidate cached provider status (call after payment/subscription updates)
 * @param userId - Provider user ID
 */
export async function invalidateProviderStatus(userId: string): Promise<void> {
    await cache.delete(`${CACHE_NAMESPACES.PROVIDER_STATUS}${userId}`);
}
