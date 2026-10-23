export type TierKey = 'STARTER' | 'GROWTH' | 'PRO' | 'ENTERPRISE';

interface TierLimits {
    maxStaff: number;
    maxServices: number;
    maxBranches: number;
    /** The plan's size. A soft limit: past it the owner is asked to move up, patients are never turned away. */
    monthlyAppointments: number;
    telegramMiniApp: boolean;
    /** Proactive "your turn is near" SMS while the patient waits. */
    priorityReminders: boolean;
    /**
     * Every SMS the clinic's patients get, of any kind (confirmation, follow-up,
     * reminder, "your turn is near"), a month. -1 = no cap. Past it messages go
     * by Telegram only, which is free. This is the plan's only running cost.
     */
    smsPerMonth: number;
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
    // Health sector only. The entry plan fits a real single clinic, and the
    // "turn is near" SMS, which is what empties the doorway, starts on Clinic
    // Plus. AfroMessage charges 0.1725 birr a message before VAT (about 0.20
    // with it), so each plan's SMS allowance keeps its running cost bounded:
    // Clinic 500 (~100 birr, 4% of the fee), Clinic Plus 2,000 (~400, 9%),
    // Multi-Branch 6,000 (~1,200, 13%). Each covers the plan's busiest month
    // with no patient on Telegram.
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
        smsPerMonth: 500,
        priorityReminders: false,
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
        smsPerMonth: 2000,
        priorityReminders: true,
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
        smsPerMonth: 6000,
        priorityReminders: true,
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
        smsPerMonth: UNLIMITED,
        priorityReminders: true,
    },
};

export const isUnlimited = (n: number) => n === UNLIMITED;
export const listTiers = (): Tier[] => [TIERS.STARTER, TIERS.GROWTH, TIERS.PRO];
