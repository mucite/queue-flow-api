export type TierKey = 'STARTER' | 'GROWTH' | 'PRO' | 'ENTERPRISE';

export interface TierLimits {
    maxStaff: number;
    maxServices: number;
    maxBranches: number;
    monthlyAppointments: number;
    telegramMiniApp: boolean;
    priorityReminders: boolean;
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

export const TIERS: Record<TierKey, Tier> = {
    STARTER: {
        key: 'STARTER',
        label: 'Starter',
        priceEtb: 2500,
        target: 'Solo clinic, small salon',
        maxStaff: 2,
        maxServices: 2,
        maxBranches: 1,
        monthlyAppointments: 500,
        telegramMiniApp: false,
        priorityReminders: false,
        analyticsLevel: 'basic',
        supportLevel: 'email',
    },
    GROWTH: {
        key: 'GROWTH',
        label: 'Growth',
        priceEtb: 5500,
        target: 'Mid clinic, spa, driving school',
        maxStaff: 6,
        maxServices: 8,
        maxBranches: 1,
        monthlyAppointments: 2000,
        telegramMiniApp: true,
        priorityReminders: false,
        analyticsLevel: 'standard',
        supportLevel: 'priority_email',
    },
    PRO: {
        key: 'PRO',
        label: 'Pro',
        priceEtb: 12000,
        target: 'Multi-branch, hospital, bank',
        maxStaff: UNLIMITED,
        maxServices: UNLIMITED,
        maxBranches: 5,
        monthlyAppointments: UNLIMITED,
        telegramMiniApp: true,
        priorityReminders: true,
        analyticsLevel: 'advanced',
        supportLevel: 'dedicated_am',
    },
    ENTERPRISE: {
        key: 'ENTERPRISE',
        label: 'Enterprise',
        priceEtb: 0,
        target: 'Multi-branch banks, hospitals, chains',
        maxStaff: UNLIMITED,
        maxServices: UNLIMITED,
        maxBranches: UNLIMITED,
        monthlyAppointments: UNLIMITED,
        telegramMiniApp: true,
        priorityReminders: true,
        analyticsLevel: 'advanced',
        supportLevel: 'dedicated_am',
    },
};

export const isUnlimited = (n: number) => n === UNLIMITED;
export const getTier = (key: TierKey): Tier => TIERS[key];
export const listTiers = (): Tier[] => [TIERS.STARTER, TIERS.GROWTH, TIERS.PRO];
export const listAllTiers = (): Tier[] => [TIERS.STARTER, TIERS.GROWTH, TIERS.PRO, TIERS.ENTERPRISE];