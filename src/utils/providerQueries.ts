/**
 * Provider Query Utilities
 * Consolidates duplicate service/appointment queries with Redis caching
 * Eliminates N+1 query patterns across the codebase
 */

import Service from '../models/Service.js';
import Appointment, { type IAppointment } from '../models/Appointment.js';
import User from '../models/User.js';
import { Types } from 'mongoose';
import { getCurrentMonthBounds } from './dateHelpers.js';
import { cache, CACHE_NAMESPACES } from './cache.js';
import { cacheService } from '../services/cache.service.js';

const SERVICE_CACHE_TTL = 60; // 1 minute - reduced to prevent stale service lists
const APPOINTMENT_COUNT_CACHE_TTL = 30; // 30 seconds - reduced for real-time booking accuracy
const STAFF_COUNT_CACHE_TTL = 60; // 1 minute - staff changes are infrequent

/**
 * Get all service IDs for a provider (cached)
 * @param providerId - Provider user ID
 * @returns Array of service ObjectIds
 */
export async function getProviderServiceIds(providerId: string): Promise<Types.ObjectId[]> {
  const cacheKey = `${CACHE_NAMESPACES.SERVICE_LIST}${providerId}`;

  const cached = await cache.get<string[]>(cacheKey);
  if (cached) {
    return cached.map(id => new Types.ObjectId(id));
  }

  const services = await Service.find({
    providerUserId: providerId,
    deletedAt: null
  }).select('_id').lean();

  const serviceIds = services.map(s => s._id);
  await cache.set(cacheKey, serviceIds.map(id => id.toString()), { ttl: SERVICE_CACHE_TTL });

  return serviceIds;
}

/**
 * Count active services for a provider (cached)
 * @param providerId - Provider user ID
 * @returns Number of active services
 */
export async function countProviderServices(providerId: string): Promise<number> {
  const serviceIds = await getProviderServiceIds(providerId);
  return serviceIds.length;
}

/**
 * Count appointments for a provider with optional filters (cached)
 * @param providerId - Provider user ID
 * @param options - Optional filters for date range and statuses
 * @returns Number of appointments matching the criteria
 */
export async function countProviderAppointments(
  providerId: string,
  options: { startDate?: Date; endDate?: Date; statuses?: IAppointment['status'][] } = {}
): Promise<number> {
  const { startDate, endDate, statuses = ['WAITING', 'SERVING', 'COMPLETED'] } = options;

  const { startOfMonth, endOfMonth } = startDate && endDate
    ? { startOfMonth: startDate, endOfMonth: endDate }
    : getCurrentMonthBounds();

  const cacheKey = `${CACHE_NAMESPACES.APPOINTMENT_COUNT}${providerId}:${startOfMonth.toISOString()}:${endOfMonth.toISOString()}:${statuses.join(',')}`;

  const cached = await cache.get<number>(cacheKey);
  if (cached !== null) {
    return cached;
  }

  const serviceIds = await getProviderServiceIds(providerId);
  if (serviceIds.length === 0) {
    return 0;
  }

  const count = await Appointment.countDocuments({
    serviceId: { $in: serviceIds },
    appointmentDate: { $gte: startOfMonth.toISOString(), $lte: endOfMonth.toISOString() },
    status: { $in: statuses }
  });

  await cache.set(cacheKey, count, { ttl: APPOINTMENT_COUNT_CACHE_TTL });
  return count;
}

/**
 * Count staff members for a provider (cached)
 * @param providerId - Provider user ID
 * @returns Number of active staff members
 */
export async function countProviderStaff(providerId: string): Promise<number> {
  const cacheKey = `${CACHE_NAMESPACES.STAFF_COUNT}${providerId}`;

  const cached = await cache.get<number>(cacheKey);
  if (cached !== null) {
    return cached;
  }

  const serviceIds = await getProviderServiceIds(providerId);
  if (serviceIds.length === 0) {
    return 0;
  }

  const count = await User.countDocuments({
    role: 'STAFF',
    assignedServiceIds: { $in: serviceIds },
    deletedAt: null,
    isActive: true
  });

  await cache.set(cacheKey, count, { ttl: STAFF_COUNT_CACHE_TTL });
  return count;
}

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
