import ProviderSubscription from '../models/ProviderSubscription.js';
import {
    SubscriptionTier,
    getTierLimits,
    getAvailableUpgrades,
    getAvailableDowngrades
} from '../config/subscription.config.js';
import { getCurrentPeriod } from './dateHelpers.js';
import {
    countProviderServices,
    countProviderAppointments,
    countProviderStaff,
    invalidateProviderCaches
} from './providerQueries.js';
import { cache, CACHE_NAMESPACES } from './cache.js';

/**
 * Cache Configuration
 * Optimized TTLs to balance freshness and performance:
 * - Subscriptions: 5 minutes (manually invalidated on changes)
 * - Usage stats: 3 minutes (relatively static between operations)
 *
 * Cache is manually invalidated after:
 * - Payment completion
 * - Subscription upgrades/downgrades
 * - Tier changes
 */
const SUBSCRIPTION_CACHE_TTL = 300; // 5 minutes - manually invalidated on changes for better performance

export type { SubscriptionTier };

/**
 * Get current active subscription for a provider (cached)
 * @param providerId - Provider user ID
 * @param fresh - If true, bypasses cache and fetches fresh data from database
 */
export async function getProviderSubscription(providerId: string, fresh: boolean = false) {
    const currentPeriod = getCurrentPeriod();
    const cacheKey = `${CACHE_NAMESPACES.SUBSCRIPTION}${providerId}:${currentPeriod}`;

    // Skip cache if fresh data requested (e.g., after payment)
    if (!fresh) {
        const cached = await cache.get<any>(cacheKey);
        if (cached) {
            return cached;
        }
    }

    // Use findOneAndUpdate with upsert to avoid race conditions
    // This ensures atomic operation - no duplicate creation
    const subscription = await ProviderSubscription.findOneAndUpdate(
        {
            providerId,
            period: currentPeriod
        },
        {
            $setOnInsert: {
                providerId,
                period: currentPeriod,
                tier: 'FREE',
                amount: 0,
                status: 'ACTIVE'
            }
        },
        {
            upsert: true,
            new: true,
            lean: true
        }
    );

    await cache.set(cacheKey, subscription, { ttl: SUBSCRIPTION_CACHE_TTL });
    return subscription;
}

/**
 * Get tier limits for a provider
 */
export async function getProviderLimits(providerId: string) {
    const subscription = await getProviderSubscription(providerId);
    return getTierLimits(subscription.tier);
}

/**
 * Check if provider can create a new service
 */
export async function canCreateService(providerId: string): Promise<{ allowed: boolean; reason?: string }> {
    const subscription = await getProviderSubscription(providerId);
    const limits = getTierLimits(subscription.tier);

    // Use cached utility instead of direct query
    const currentServiceCount = await countProviderServices(providerId);

    if (currentServiceCount >= limits.services) {
        return {
            allowed: false,
            reason: `${subscription.tier} plan allows only ${limits.services} service(s). Upgrade to ENTERPRISE for unlimited services.`
        };
    }

    return { allowed: true };
}

/**
 * Check if provider can add a desk to a service
 */
export async function canAddDesk(providerId: string, currentDeskCount: number): Promise<{ allowed: boolean; reason?: string }> {
    const subscription = await getProviderSubscription(providerId);
    const limits = getTierLimits(subscription.tier);

    if (currentDeskCount > limits.desks) {
        return {
            allowed: false,
            reason: `${subscription.tier} plan allows only ${limits.desks} desk(s). Upgrade to ENTERPRISE for unlimited desks.`
        };
    }

    return { allowed: true };
}

/**
 * Check if provider can add a staff member
 */
export async function canAddStaff(providerId: string): Promise<{ allowed: boolean; reason?: string }> {
    const subscription = await getProviderSubscription(providerId);
    const limits = getTierLimits(subscription.tier);

    // ENTERPRISE tier has no limits
    if (subscription.tier === 'ENTERPRISE') {
        return { allowed: true };
    }

    // Use cached utility to count staff
    const currentStaffCount = await countProviderStaff(providerId);

    if (currentStaffCount >= limits.staff) {
        return {
            allowed: false,
            reason: `${subscription.tier} plan allows only ${limits.staff} staff member(s). Upgrade to PROFESSIONAL for more staff.`
        };
    }

    return { allowed: true };
}

/**
 * Check if provider can book more appointments this month
 */
export async function canBookAppointment(providerId: string): Promise<{ allowed: boolean; reason?: string; current?: number; limit?: number }> {
    const subscription = await getProviderSubscription(providerId);
    const limits = getTierLimits(subscription.tier);

    // ENTERPRISE tier has no limits
    if (subscription.tier === 'ENTERPRISE') {
        return { allowed: true };
    }

    // Use cached utility instead of duplicate query
    const appointmentCount = await countProviderAppointments(providerId);

    if (appointmentCount >= limits.monthlyAppointments) {
        return {
            allowed: false,
            reason: `${subscription.tier} plan allows only ${limits.monthlyAppointments} appointments per month. Upgrade to ENTERPRISE for unlimited appointments.`,
            current: appointmentCount,
            limit: limits.monthlyAppointments
        };
    }

    return {
        allowed: true,
        current: appointmentCount,
        limit: limits.monthlyAppointments
    };
}

/**
 * Get current usage stats for a provider (cached)
 * @param providerId - Provider user ID
 * @param fresh - If true, bypasses cache and fetches fresh data from database
 */
export async function getProviderUsageStats(providerId: string, fresh: boolean = false) {
    const cacheKey = `${CACHE_NAMESPACES.PROVIDER_USAGE}${providerId}`;

    // Skip cache if fresh data requested
    if (!fresh) {
        const cached = await cache.get<any>(cacheKey);
        if (cached) {
            return cached;
        }
    }

    const subscription = await getProviderSubscription(providerId, fresh);
    const limits = getTierLimits(subscription.tier);

    // Use cached utilities - single source of truth, no duplication
    const serviceCount = await countProviderServices(providerId);
    const appointmentCount = await countProviderAppointments(providerId);

    const stats = {
        tier: subscription.tier,
        status: subscription.status,
        period: subscription.period,
        services: {
            current: serviceCount,
            limit: limits.services,
            percentage: limits.services === Infinity ? 0 : (serviceCount / limits.services) * 100
        },
        appointments: {
            current: appointmentCount,
            limit: limits.monthlyAppointments,
            percentage: limits.monthlyAppointments === Infinity ? 0 : (appointmentCount / limits.monthlyAppointments) * 100
        },
        desks: {
            limit: limits.desks
        }
    };

    await cache.set(cacheKey, stats, { ttl: 180 }); // 3 minutes - longer TTL for better performance
    return stats;
}

/**
 * Check if the provider subscription is active and valid
 */
export async function isSubscriptionActive(providerId: string): Promise<boolean> {
    const subscription = await getProviderSubscription(providerId);

    // Handle legacy FREE tier (no expiration check needed)
    if (subscription.tier === 'FREE') {
        return subscription.status === 'ACTIVE';
    }

    // STARTER, PROFESSIONAL, ENTERPRISE: Check if paid and not expired
    if (subscription.tier === 'STARTER' || subscription.tier === 'PROFESSIONAL' || subscription.tier === 'ENTERPRISE') {
        return subscription.status === 'ACTIVE' &&
               (!subscription.expiresAt || subscription.expiresAt > new Date());
    }

    // Handle any other legacy tiers (STANDARD, PRO)
    return subscription.status === 'ACTIVE' &&
           (!subscription.expiresAt || subscription.expiresAt > new Date());
}

/**
 * Get available tier upgrades for a provider
 */
export async function getProviderAvailableUpgrades(providerId: string): Promise<SubscriptionTier[]> {
    const subscription = await getProviderSubscription(providerId);
    return getAvailableUpgrades(subscription.tier);
}

/**
 * Get available tier downgrades for a provider
 */
export async function getProviderAvailableDowngrades(providerId: string): Promise<SubscriptionTier[]> {
    const subscription = await getProviderSubscription(providerId);
    return getAvailableDowngrades(subscription.tier);
}

/**
 * Invalidate subscription cache for a provider
 * Call this after subscription changes (upgrades, payments, etc.)
 */
export async function invalidateSubscriptionCache(providerId: string): Promise<void> {
    await Promise.all([
        cache.deletePattern(`${CACHE_NAMESPACES.SUBSCRIPTION}${providerId}*`),
        invalidateProviderCaches(providerId)
    ]);
}