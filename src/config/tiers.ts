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
    /** Multi-Branch only: each branch past maxBranches, a month, and the SMS it adds. 0 = cannot buy more. */
    extraBranchPriceEtb: number;
    extraBranchSms: number;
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
    // with no patient on Telegram. A branch is another clinic, so Clinic and
    // Clinic Plus cover one; Multi-Branch covers three, and each one past that
    // is 3,000 birr a month with 2,000 more SMS.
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
        extraBranchPriceEtb: 0,
        extraBranchSms: 0,
        priorityReminders: false,
    },
    GROWTH: {
        key: 'GROWTH',
        label: 'Clinic Plus',
        priceEtb: 4500,
        target: 'Busy clinic with several rooms',
        maxStaff: 15,
        maxServices: 12,
        maxBranches: 1,
        monthlyAppointments: 6000,
        telegramMiniApp: true,
        smsPerMonth: 2000,
        extraBranchPriceEtb: 0,
        extraBranchSms: 0,
        priorityReminders: true,
    },
    PRO: {
        key: 'PRO',
        label: 'Multi-Branch',
        priceEtb: 9500,
        target: 'Clinic groups and hospital outpatient departments',
        maxStaff: UNLIMITED,
        maxServices: UNLIMITED,
        maxBranches: 3,
        monthlyAppointments: UNLIMITED,
        telegramMiniApp: true,
        smsPerMonth: 6000,
        extraBranchPriceEtb: 3000,
        extraBranchSms: 2000,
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
        extraBranchPriceEtb: 0,
        extraBranchSms: 0,
        priorityReminders: true,
    },
};

export const isUnlimited = (n: number) => n === UNLIMITED;

/** Branches a subscription covers: the plan's, or more where the plan sells extra ones. */
export const branchesFor = (tierKey: TierKey, paidBranches?: number | null): number => {
    const tier = TIERS[tierKey];
    if (isUnlimited(tier.maxBranches) || tier.extraBranchPriceEtb <= 0) return tier.maxBranches;
    return Math.max(tier.maxBranches, Math.floor(Number(paidBranches) || 0));
};

const extraBranches = (tierKey: TierKey, paidBranches?: number | null) => {
    const tier = TIERS[tierKey];
    if (isUnlimited(tier.maxBranches)) return 0;
    return Math.max(0, branchesFor(tierKey, paidBranches) - tier.maxBranches);
};

/** The monthly price for a plan with this many branches paid for. */
export const monthlyPriceFor = (tierKey: TierKey, paidBranches?: number | null): number =>
    TIERS[tierKey].priceEtb + extraBranches(tierKey, paidBranches) * TIERS[tierKey].extraBranchPriceEtb;

/** The monthly SMS allowance for a plan with this many branches paid for. */
export const smsAllowanceFor = (tierKey: TierKey, paidBranches?: number | null): number => {
    const tier = TIERS[tierKey];
    if (isUnlimited(tier.smsPerMonth)) return tier.smsPerMonth;
    return tier.smsPerMonth + extraBranches(tierKey, paidBranches) * tier.extraBranchSms;
};

/** Branches to charge for at checkout: Multi-Branch only, at least its included three. */
export const branchesToBuy = (tierKey: TierKey, requested: unknown): number | undefined => {
    const tier = TIERS[tierKey];
    if (tier.extraBranchPriceEtb <= 0 || isUnlimited(tier.maxBranches)) return undefined;
    const n = Math.floor(Number(requested) || tier.maxBranches);
    return Math.min(100, Math.max(tier.maxBranches, n));
};
export const listTiers = (): Tier[] => [TIERS.STARTER, TIERS.GROWTH, TIERS.PRO];
