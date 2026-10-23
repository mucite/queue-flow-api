export type TierKey = 'STARTER' | 'GROWTH' | 'PRO' | 'ENTERPRISE';

interface TierLimits {
    maxStaff: number;
    maxServices: number;
    maxBranches: number;
    monthlyAppointments: number;
    telegramMiniApp: boolean;
    /** Proactive "your turn is near" SMS while the customer waits. High volume. */
    priorityReminders: boolean;
    /** "Your turn is near" SMS a month, for customers not on Telegram. -1 = no cap. */
    reminderSmsPerMonth: number;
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

const UNLIMITED = -1;

/** Prepay discount by number of months (1 = no discount) */
const BILLING_DISCOUNTS: Record<number, number> = {
    3:  0,
    6:  0.10,
    12: 0.15,
};

/** Returns the total charged amount after prepay discount. */
export const computeBillingAmount = (monthlyPrice: number, months: number): number => {
    const discount = BILLING_DISCOUNTS[months] ?? 0;
    return Math.round(monthlyPrice * months * (1 - discount));
};

export const TIERS: Record<TierKey, Tier> = {
    // Health sector only. Prices are set to be taken seriously by a clinic,
    // not to be the cheapest: the entry plan fits a real single clinic, and
    // the "turn is near" SMS, which is what empties the doorway, starts on
    // Clinic Plus with a monthly cap that keeps its cost to a small share of
    // the fee (one SMS part is about 0.40 birr).
    STARTER: {
        key: 'STARTER',
        label: 'Clinic',
        priceEtb: 2500,
        target: 'One clinic, up to about 80 patients a day',
        maxStaff: 5,
        maxServices: 4,
        maxBranches: 1,
        monthlyAppointments: 2500,
        telegramMiniApp: false,
        priorityReminders: false,
        reminderSmsPerMonth: 0,
        confirmationSms: true,
        analyticsLevel: 'basic',
        supportLevel: 'email',
    },
    GROWTH: {
        key: 'GROWTH',
        label: 'Clinic Plus',
        priceEtb: 4500,
        target: 'Busy clinic with several rooms, up to 3 branches',
        maxStaff: 15,
        maxServices: 12,
        maxBranches: 3,
        monthlyAppointments: 6000,
        telegramMiniApp: true,
        priorityReminders: true,
        reminderSmsPerMonth: 1500,
        confirmationSms: true,
        analyticsLevel: 'standard',
        supportLevel: 'priority_email',
    },
    PRO: {
        key: 'PRO',
        label: 'Multi-Branch',
        priceEtb: 9500,
        target: 'Clinic groups and hospital outpatient departments',
        maxStaff: UNLIMITED,
        maxServices: UNLIMITED,
        maxBranches: UNLIMITED,
        monthlyAppointments: UNLIMITED,
        telegramMiniApp: true,
        priorityReminders: true,
        reminderSmsPerMonth: 5000,
        confirmationSms: true,
        analyticsLevel: 'advanced',
        supportLevel: 'dedicated_am',
    },
    ENTERPRISE: {
        key: 'ENTERPRISE',
        label: 'Enterprise',
        priceEtb: 0,
        target: 'Hospitals and national health networks',
        maxStaff: UNLIMITED,
        maxServices: UNLIMITED,
        maxBranches: UNLIMITED,
        monthlyAppointments: UNLIMITED,
        telegramMiniApp: true,
        priorityReminders: true,
        reminderSmsPerMonth: UNLIMITED,
        confirmationSms: true,
        analyticsLevel: 'advanced',
        supportLevel: 'dedicated_am',
    },
};

export const isUnlimited = (n: number) => n === UNLIMITED;
export const listTiers = (): Tier[] => [TIERS.STARTER, TIERS.GROWTH, TIERS.PRO];
