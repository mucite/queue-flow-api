/**
 * Centralized Subscription Configuration
 * Single source of truth for all subscription-related settings
 */

export type SubscriptionTier = 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE';

export interface TierPricing {
    monthly: number;  // For ENTERPRISE, use 0 (contact sales for actual price)
    currency: 'ETB';
    displayAsCustom?: boolean;  // Display as "Custom" in UI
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
 * Updated pricing: STARTER 1,500 ETB | PROFESSIONAL 2,500 ETB | ENTERPRISE custom
 *
 * NOTE: STARTER has limited appointments (1,000/month) to match desk capacity
 * 3 desks × 8 hours/day × 4 appointments/hour × 30 days ≈ 2,880 theoretical max
 * Setting at 1,000/month gives reasonable capacity with buffer
 */
export const SUBSCRIPTION_CONFIG: Record<SubscriptionTier, TierConfig> = {
    STARTER: {
        pricing: {
            monthly: 1500,
            currency: 'ETB'
        },
        limits: {
            services: 3,                  // 3 service locations
            desks: 3,                     // 3 desks per service
            monthlyAppointments: 1000,    // 1,000 appointments/month (not unlimited - matches capacity)
            staff: 5                      // 5 staff members
        },
        features: {
            prioritySupport: false,
            advancedAnalytics: false,
            analytics: true,              // Basic analytics
            emailSupport: true            // Email support
        },
        isActive: true
    },
    PROFESSIONAL: {
        pricing: {
            monthly: 2500,
            currency: 'ETB'
        },
        limits: {
            services: 10,                 // 10 service locations (not unlimited)
            desks: 10,                    // 10 desks per service
            monthlyAppointments: 5000,    // 5,000 appointments/month (not unlimited)
            staff: 20                     // 20 staff members
        },
        features: {
            prioritySupport: true,        // Priority support
            advancedAnalytics: true,      // Advanced analytics
            analytics: true,
            emailSupport: true
        },
        isActive: true
    },
    ENTERPRISE: {
        pricing: {
            monthly: 0,                   // Contact sales for pricing (0 = custom pricing)
            currency: 'ETB',
            displayAsCustom: true         // Display as "Custom" in UI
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
            // Plus: Dedicated account manager, custom integrations, SLA, 24/7 support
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
 * Returns 0 for ENTERPRISE (custom pricing - contact sales)
 */
export function getTierPrice(tier: SubscriptionTier): number {
    return SUBSCRIPTION_CONFIG[tier].pricing.monthly;
}

/**
 * Get display price for a tier (returns "Custom" for ENTERPRISE)
 */
export function getTierDisplayPrice(tier: SubscriptionTier): string | number {
    const config = SUBSCRIPTION_CONFIG[tier];
    if (config.pricing.displayAsCustom) {
        return 'Custom';
    }
    return config.pricing.monthly;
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
    const tierOrder: SubscriptionTier[] = ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'];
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

    const tierOrder: SubscriptionTier[] = ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'];
    const currentIndex = tierOrder.indexOf(currentTier);

    return tierOrder
        .slice(0, currentIndex)
        .filter(tier => isTierActive(tier));
}

/**
 * Check if a tier is an upgrade from the current tier
 */
export function isUpgrade(currentTier: SubscriptionTier, targetTier: SubscriptionTier): boolean {
    const tierOrder: SubscriptionTier[] = ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'];
    return tierOrder.indexOf(targetTier) > tierOrder.indexOf(currentTier);
}

/**
 * Check if a tier is a downgrade from the current tier
 */
export function isDowngrade(currentTier: SubscriptionTier, targetTier: SubscriptionTier): boolean {
    const tierOrder: SubscriptionTier[] = ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'];
    return tierOrder.indexOf(targetTier) < tierOrder.indexOf(currentTier);
}