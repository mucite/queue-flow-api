/**
 * Centralized Subscription Configuration
 * Single source of truth for all subscription-related settings
 */

export type SubscriptionTier = 'FREE' | 'STANDARD' | 'PRO';

export interface TierPricing {
    monthly: number;
    currency: 'ETB';
}

export interface TierLimits {
    services: number;
    desks: number;
    monthlyAppointments: number;
    staff: number;
}

export interface TierFeatures {
    prioritySupport: boolean;
    advancedAnalytics: boolean;
    analytics: boolean;
    emailSupport: boolean;
}

export interface TierConfig {
    pricing: TierPricing;
    limits: TierLimits;
    features: TierFeatures;
    isActive: boolean;
}

/**
 * Subscription tier configuration
 */
export const SUBSCRIPTION_CONFIG: Record<SubscriptionTier, TierConfig> = {
    FREE: {
        pricing: {
            monthly: 0,
            currency: 'ETB'
        },
        limits: {
            services: 1,
            desks: 1,
            monthlyAppointments: 30,
            staff: 1
        },
        features: {
            prioritySupport: false,
            advancedAnalytics: false,
            analytics: false,
            emailSupport: false
        },
        isActive: true
    },
    STANDARD: {
        pricing: {
            monthly: 1000,
            currency: 'ETB'
        },
        limits: {
            services: 3,
            desks: 3,
            monthlyAppointments: 200,
            staff: 3
        },
        features: {
            prioritySupport: false,
            advancedAnalytics: false,
            analytics: true,
            emailSupport: true
        },
        isActive: true
    },
    PRO: {
        pricing: {
            monthly: 2000,
            currency: 'ETB'
        },
        limits: {
            services: Infinity,
            desks: Infinity,
            monthlyAppointments: Infinity,
            staff: Infinity
        },
        features: {
            prioritySupport: true,
            advancedAnalytics: true,
            analytics: true,
            emailSupport: true
        },
        isActive: true
    }
};

/**
 * Transition rules for tier changes
 */
export const TRANSITION_RULES = {
    allowDowngrade: true,
    downgradeTiming: 'IMMEDIATE' as const,
    upgradeTiming: 'IMMEDIATE' as const,
    prorateUpgrades: false,
    refundDowngrades: false,
    gracePeriodDays: 3
};

/**
 * Helper Functions
 */

/**
 * Get configuration for a specific tier
 */
export function getTierConfig(tier: SubscriptionTier): TierConfig {
    return SUBSCRIPTION_CONFIG[tier];
}

/**
 * Get price for a specific tier
 */
export function getTierPrice(tier: SubscriptionTier): number {
    return SUBSCRIPTION_CONFIG[tier].pricing.monthly;
}

/**
 * Get limits for a specific tier
 */
export function getTierLimits(tier: SubscriptionTier): TierLimits {
    return SUBSCRIPTION_CONFIG[tier].limits;
}

/**
 * Get features for a specific tier
 */
export function getTierFeatures(tier: SubscriptionTier): TierFeatures {
    return SUBSCRIPTION_CONFIG[tier].features;
}

/**
 * Get all active tiers
 */
export function getAllActiveTiers(): SubscriptionTier[] {
    return (Object.keys(SUBSCRIPTION_CONFIG) as SubscriptionTier[])
        .filter(tier => SUBSCRIPTION_CONFIG[tier].isActive);
}

/**
 * Check if a tier is active
 */
export function isTierActive(tier: SubscriptionTier): boolean {
    return SUBSCRIPTION_CONFIG[tier].isActive;
}

/**
 * Validate tier transition
 */
export function isValidTierTransition(fromTier: SubscriptionTier, toTier: SubscriptionTier): boolean {
    if (fromTier === toTier) {
        return false;
    }

    // Check if both tiers are active
    if (!isTierActive(fromTier) || !isTierActive(toTier)) {
        return false;
    }

    return true;
}

/**
 * Get available upgrade options for a tier
 */
export function getAvailableUpgrades(currentTier: SubscriptionTier): SubscriptionTier[] {
    const tierOrder: SubscriptionTier[] = ['FREE', 'STANDARD', 'PRO'];
    const currentIndex = tierOrder.indexOf(currentTier);

    return tierOrder
        .slice(currentIndex + 1)
        .filter(tier => isTierActive(tier));
}

/**
 * Get available downgrade options for a tier
 */
export function getAvailableDowngrades(currentTier: SubscriptionTier): SubscriptionTier[] {
    if (!TRANSITION_RULES.allowDowngrade) {
        return [];
    }

    const tierOrder: SubscriptionTier[] = ['FREE', 'STANDARD', 'PRO'];
    const currentIndex = tierOrder.indexOf(currentTier);

    return tierOrder
        .slice(0, currentIndex)
        .filter(tier => isTierActive(tier));
}

/**
 * Check if tier is an upgrade from current tier
 */
export function isUpgrade(currentTier: SubscriptionTier, targetTier: SubscriptionTier): boolean {
    const tierOrder: SubscriptionTier[] = ['FREE', 'STANDARD', 'PRO'];
    return tierOrder.indexOf(targetTier) > tierOrder.indexOf(currentTier);
}

/**
 * Check if tier is a downgrade from current tier
 */
export function isDowngrade(currentTier: SubscriptionTier, targetTier: SubscriptionTier): boolean {
    const tierOrder: SubscriptionTier[] = ['FREE', 'STANDARD', 'PRO'];
    return tierOrder.indexOf(targetTier) < tierOrder.indexOf(currentTier);
}