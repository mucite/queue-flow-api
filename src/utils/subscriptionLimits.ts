import ProviderSubscription from '../models/ProviderSubscription';
import Service from '../models/Service';
import Appointment from '../models/Appointment';
import {
    SubscriptionTier,
    getTierLimits,
    getAvailableUpgrades,
    getAvailableDowngrades
} from '../config/subscription.config';
import { getCurrentPeriod } from './dateHelpers';
import {
    countProviderServices,
    countProviderAppointments,
    invalidateProviderCaches
} from './providerQueries';
import { cache, CACHE_NAMESPACES } from './cache';

/**
 * Cache Configuration
 * Short TTLs to prevent stale data after critical operations:
 * - Subscriptions: 30s (upgrades/payments need quick visibility)
 * - Usage stats: 60s (real-time accuracy for limits)
 *
 * Fresh reads (bypass cache) recommended after:
 * - Payment completion
 * - Subscription upgrades/downgrades
 * - When displaying post-payment confirmation
 */
const SUBSCRIPTION_CACHE_TTL = 30; // 30 seconds - short TTL to prevent stale data after upgrades/payments

/**
 * Subscription tier pricing (in Ethiopian Birr)
 * @deprecated Use getTierPrice() from subscription.config.ts instead
 */
export const TIER_PRICING = {
    FREE: 0,
    STANDARD: 1000,
    PRO: 2000
} as const;

/**
 * Subscription tier limits
 * @deprecated Use getTierLimits() from subscription.config.ts instead
 */
export const TIER_LIMITS = {
    FREE: {
        services: 1,
        desks: 1,
        monthlyAppointments: 30,
        staff: 1
    },
    STANDARD: {
        services: 3,
        desks: 3,
        monthlyAppointments: 200,
        staff: 3
    },
    PRO: {
        services: Infinity,
        desks: Infinity,
        monthlyAppointments: Infinity,
        staff: Infinity
    }
} as const;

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

    let subscription = await ProviderSubscription.findOne({
        providerId,
        period: currentPeriod
    }).lean();

    // If no subscription exists, create a FREE tier subscription
    if (!subscription) {
        subscription = await ProviderSubscription.create({
            providerId,
            period: currentPeriod,
            tier: 'FREE',
            amount: 0,
            status: 'ACTIVE'
        });
    }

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
            reason: `${subscription.tier} tier allows only ${limits.services} service(s). Upgrade to PRO for unlimited services.`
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
            reason: `${subscription.tier} tier allows only ${limits.desks} desk(s). Upgrade to PRO for unlimited desks.`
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

    // PRO tier has no limits
    if (subscription.tier === 'PRO') {
        return { allowed: true };
    }

    // Use cached utility instead of duplicate query
    const appointmentCount = await countProviderAppointments(providerId);

    if (appointmentCount >= limits.monthlyAppointments) {
        return {
            allowed: false,
            reason: `${subscription.tier} tier allows only ${limits.monthlyAppointments} appointments per month. Upgrade to PRO for unlimited appointments.`,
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

    await cache.set(cacheKey, stats, { ttl: 60 }); // 1 minute TTL
    return stats;
}

/**
 * Check if provider subscription is active and valid
 */
export async function isSubscriptionActive(providerId: string): Promise<boolean> {
    const subscription = await getProviderSubscription(providerId);

    if (subscription.tier === 'FREE') {
        return subscription.status === 'ACTIVE';
    }

    if (subscription.tier === 'STANDARD' || subscription.tier === 'PRO') {
        // Check if paid and not expired
        return subscription.status === 'ACTIVE' &&
               (!subscription.expiresAt || subscription.expiresAt > new Date());
    }

    return false;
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