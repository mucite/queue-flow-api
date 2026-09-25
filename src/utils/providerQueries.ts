/**
 * Provider Query Utilities
 * Consolidates duplicate service/appointment queries with Redis caching
 * Eliminates N+1 query patterns across the codebase
 */

import { cache, CACHE_NAMESPACES } from './cache.js';
import { cacheService } from '../services/cache.service.js';

/**
 * Invalidate all caches related to a provider
 * Call this after creating/deleting services, appointments, or staff
 * @param providerId - Provider user ID
 */
export async function invalidateProviderCaches(providerId: string): Promise<void> {
  await Promise.all([
    cache.deletePattern(`${CACHE_NAMESPACES.SERVICE_LIST}${providerId}*`),
    cache.deletePattern(`${CACHE_NAMESPACES.APPOINTMENT_COUNT}${providerId}*`),
    cache.deletePattern(`${CACHE_NAMESPACES.PROVIDER_USAGE}${providerId}*`),
    cache.deletePattern(`${CACHE_NAMESPACES.STAFF_COUNT}${providerId}*`),
    // Invalidate /today endpoint performance cache
    cacheService.del(`provider:services:${providerId}`)
  ]);
}
