export type TierKey = 'STARTER' | 'GROWTH' | 'PRO' | 'ENTERPRISE';

export interface TierLimits {
    maxStaff: number;
    maxServices: number;
    maxBranches: number;
    monthlyAppointments: number;
    telegramMiniApp: boolean;
    /** Proactive "your turn is near" SMS while the customer waits. High volume. */
    priorityReminders: boolean;
    /** One SMS receipt per booking, when the customer is not on Telegram. */
    confirmationSms: boolean;
    analyticsLevel: 'basic' | 'standard' | 'advanced';
    supportLevel: 'email' | 'priority_email' | 'dedicated_am';
}

export interface Tier extends TierLimits {
    key: TierKey;
    label: string;
    priceEtb: number;
    target: string;
}

export const UNLIMITED = -1;

/** Prepay discount by number of months (1 = no discount) */
export const BILLING_DISCOUNTS: Record<number, number> = {
    3:  0,
    6:  0.15,
    12: 0.20,
};

/** Returns the total charged amount after prepay discount. */
export const computeBillingAmount = (monthlyPrice: number, months: number): number => {
    const discount = BILLING_DISCOUNTS[months] ?? 0;
    return Math.round(monthlyPrice * months * (1 - discount));
};

export const TIERS: Record<TierKey, Tier> = {
    STARTER: {
        key: 'STARTER',
        label: 'Single Location',
        priceEtb: 1500,
        target: 'Solo clinic · Single-instructor driving school',
        maxStaff: 2,
        maxServices: 2,
        maxBranches: 1,
        monthlyAppointments: 1000,
        telegramMiniApp: false,
        priorityReminders: false,
        confirmationSms: true,
        analyticsLevel: 'basic',
        supportLevel: 'email',
    },
    GROWTH: {
        key: 'GROWTH',
        label: 'Multi-Staff',
        priceEtb: 5500,
        target: 'Mid clinic · Salon · Spa · Driving school',
        maxStaff: 10,
        maxServices: 8,
        maxBranches: 3,
        monthlyAppointments: 2000,
        telegramMiniApp: true,
        priorityReminders: false,
        confirmationSms: true,
        analyticsLevel: 'standard',
        supportLevel: 'priority_email',
    },
    PRO: {
        key: 'PRO',
        label: 'Multi-Branch',
        priceEtb: 12000,
        target: 'Multi-branch clinic · Driving school chain',
        maxStaff: UNLIMITED,
        maxServices: UNLIMITED,
        maxBranches: UNLIMITED,
        monthlyAppointments: UNLIMITED,
        telegramMiniApp: true,
        priorityReminders: true,
        confirmationSms: true,
        analyticsLevel: 'advanced',
        supportLevel: 'dedicated_am',
    },
    ENTERPRISE: {
        key: 'ENTERPRISE',
        label: 'Enterprise',
        priceEtb: 0,
        target: 'Hospitals · Banks · Enterprise chains',
        maxStaff: UNLIMITED,
        maxServices: UNLIMITED,
        maxBranches: UNLIMITED,
        monthlyAppointments: UNLIMITED,
        telegramMiniApp: true,
        priorityReminders: true,
        confirmationSms: true,
        analyticsLevel: 'advanced',
        supportLevel: 'dedicated_am',
    },
};

export const isUnlimited = (n: number) => n === UNLIMITED;
export const getTier = (key: TierKey): Tier => TIERS[key];
export const listTiers = (): Tier[] => [TIERS.STARTER, TIERS.GROWTH, TIERS.PRO];
export const listAllTiers = (): Tier[] => [TIERS.STARTER, TIERS.GROWTH, TIERS.PRO, TIERS.ENTERPRISE];
