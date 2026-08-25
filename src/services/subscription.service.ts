import { Types } from 'mongoose';
import Subscription, { ISubscription, SubscriptionStatus } from '../models/Subscription.js';
import SubscriptionPayment from '../models/SubscriptionPayment.js';
import Service from '../models/Service.js';
import User from '../models/User.js';
import Appointment from '../models/Appointment.js';
import { TIERS, TierKey, isUnlimited, Tier } from '../config/tiers.js';
import { cacheService } from './cache.service.js';
import { REQUIRE_ACTIVE_SUBSCRIPTION } from '../config/env.js';

type ObjectIdLike = Types.ObjectId | string;

export const getActiveSubscription = async (providerId: ObjectIdLike): Promise<ISubscription | null> => {
    return Subscription.findOne({ providerId });
};

export const isSubscriptionActive = (sub: ISubscription | null | undefined): boolean => {
    if (!sub) return false;
    if (sub.status === 'CANCELLED' || sub.status === 'EXPIRED') return false;
    return sub.currentPeriodEnd.getTime() > Date.now();
};

export const getTierForProvider = async (providerId: ObjectIdLike): Promise<Tier> => {
    const sub = await Subscription.findOne({ providerId }).lean();
    const active = sub && sub.status === 'ACTIVE' && sub.currentPeriodEnd.getTime() > Date.now();
    const tierKey: TierKey = active ? (sub.tier as TierKey) : 'STARTER';
    return TIERS[tierKey];
};

const MS_PER_MONTH = 30 * 24 * 60 * 60 * 1000;

export const activateOrExtend = async (
    providerId: ObjectIdLike,
    tier: TierKey,
    months: number,
    opts?: { paymentId?: ObjectIdLike; grantedBy?: ObjectIdLike; notes?: string }
): Promise<ISubscription> => {
    const existing = await Subscription.findOne({ providerId });
    const now = new Date();

    // Time already paid for that is still unused. We only carry it when the
    // sub is genuinely live (not cancelled, not refunded). Refunded time was
    // given back as money and must not also be credited as time.
    const hasLiveRemaining = !!existing
        && !existing.refundedAt
        && existing.status !== 'CANCELLED'
        && existing.status !== 'EXPIRED'
        && existing.currentPeriodEnd.getTime() > now.getTime();

    let carriedMs = 0;
    if (hasLiveRemaining && existing) {
        const remainingMs = existing.currentPeriodEnd.getTime() - now.getTime();
        if (existing.tier === tier) {
            carriedMs = remainingMs;
        } else {
            const oldPrice = TIERS[existing.tier as TierKey]?.priceEtb ?? 0;
            const newPrice = TIERS[tier]?.priceEtb ?? 0;
            if (oldPrice > 0 && newPrice > 0 && newPrice > oldPrice) {
                // Upgrade: convert remaining value at old price to fewer days
                // at the higher new price, so users can't pay Starter rates
                // for Growth service during carried-over time.
                carriedMs = Math.floor(remainingMs * (oldPrice / newPrice));
            } else {
                // Downgrade or custom-priced tier: carry time as-is. We never
                // expand time on a downgrade — that would reward paying for
                // a lower plan with more calendar days than the user bought.
                carriedMs = remainingMs;
            }
        }
    }

    const newEnd = new Date(now.getTime() + carriedMs + months * MS_PER_MONTH);
    const isFirstRealPayment = !!opts?.paymentId && (!existing || !existing.firstPaidAt);
    const tierChanged = !!existing && existing.tier !== tier;

    const update: Partial<ISubscription> = {
        tier,
        status: 'ACTIVE' as SubscriptionStatus,
        currentPeriodStart: !existing || tierChanged ? now : existing.currentPeriodStart,
        currentPeriodEnd: newEnd,
        scheduledTierChange: undefined,
        lastPaymentId: opts?.paymentId as any,
        grantedBy: opts?.grantedBy as any,
        notes: opts?.notes,
        ...(isFirstRealPayment && { firstPaidAt: now }),
    };

    if (!existing) {
        const created = await Subscription.create({ providerId, ...update });
        await cacheService.invalidateServiceList('services:list:*');
        return created;
    }

    Object.assign(existing, update);
    await existing.save();
    await cacheService.invalidateServiceList('services:list:*');
    return existing;
};

export const REFUND_WINDOW_DAYS = 14;

export const getRefundEligibility = (sub: ISubscription | null | undefined): { eligible: boolean; eligibleUntil?: Date } => {
    if (!sub || !sub.firstPaidAt || sub.refundedAt) return { eligible: false };
    const eligibleUntil = new Date(sub.firstPaidAt.getTime() + REFUND_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    return { eligible: eligibleUntil.getTime() > Date.now(), eligibleUntil };
};

/**
 * Replay COMPLETED non-refunded payments through the activateOrExtend pro-rate logic
 * to recover the correct currentPeriodEnd. Used to repair records bloated by the
 * pre-pro-rate implementation that just stacked months on top of carried time.
 */
export const recomputeSubscriptionFromPayments = async (providerId: ObjectIdLike): Promise<ISubscription | null> => {
    const raw = await SubscriptionPayment.find({
        providerId,
        status: 'COMPLETED',
    }).sort({ paidAt: 1, createdAt: 1 }).lean();

    const validPayments = raw
        .map(p => {
            const ts = p.paidAt ?? p.createdAt;
            const ms = ts ? new Date(ts as any).getTime() : NaN;
            return { p, ms };
        })
        .filter(({ ms, p }) => Number.isFinite(ms) && Number.isFinite(p.months) && p.months > 0);

    if (validPayments.length === 0) return null;

    let endMs = 0;
    let currentTier: TierKey = validPayments[0].p.tier as TierKey;
    const firstPaidAtMs = validPayments[0].ms;

    for (const { p, ms: paidAtMs } of validPayments) {
        const tier = p.tier as TierKey;
        const newPrice = TIERS[tier]?.priceEtb ?? 0;

        let carriedMs = 0;
        if (endMs > paidAtMs) {
            const remainingMs = endMs - paidAtMs;
            if (currentTier === tier) {
                carriedMs = remainingMs;
            } else {
                const oldPrice = TIERS[currentTier]?.priceEtb ?? 0;
                if (oldPrice > 0 && newPrice > 0 && newPrice > oldPrice) {
                    carriedMs = Math.floor(remainingMs * (oldPrice / newPrice));
                } else {
                    carriedMs = remainingMs;
                }
            }
        }
        endMs = paidAtMs + carriedMs + p.months * MS_PER_MONTH;
        currentTier = tier;
    }

    if (!Number.isFinite(endMs) || !Number.isFinite(firstPaidAtMs)) return null;

    const now = Date.now();
    const status: SubscriptionStatus = endMs > now ? 'ACTIVE' : 'EXPIRED';

    const sub = await Subscription.findOneAndUpdate(
        { providerId },
        {
            $set: {
                tier: currentTier,
                status,
                currentPeriodEnd: new Date(endMs),
                firstPaidAt: new Date(firstPaidAtMs),
            },
            $unset: { refundedAt: 1 },
        },
        { new: true }
    );
    if (sub) await cacheService.invalidateServiceList('services:list:*');
    return sub;
};

export const scheduleTierChange = async (providerId: ObjectIdLike, tier: TierKey) => {
    return Subscription.findOneAndUpdate(
        { providerId },
        { scheduledTierChange: tier },
        { new: true }
    );
};

export interface UsageSnapshot {
    staffCount: number;
    serviceCount: number;
    branchCount: number;
    appointmentsThisMonth: number;
}

export const getUsageSnapshot = async (providerId: ObjectIdLike): Promise<UsageSnapshot> => {
    const providerObjectId = new Types.ObjectId(String(providerId));
    const services = await Service.find({ providerUserId: providerObjectId, deletedAt: null })
        .select('_id branch').lean();
    const serviceIds = services.map(s => s._id);
    const staffCount = serviceIds.length > 0
        ? await User.countDocuments({
            role: 'STAFF',
            isActive: true,
            deletedAt: null,
            assignedServiceIds: { $in: serviceIds },
        })
        : 0;

    const branches = new Set(services.map(s => s.branch || 'default').filter(Boolean));
    const serviceCount = services.length;
    const branchCount = branches.size;

    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const appointmentsThisMonth = serviceIds.length > 0
        ? await Appointment.countDocuments({
            serviceId: { $in: serviceIds },
            createdAt: { $gte: monthStart },
            status: { $nin: ['CANCELLED'] },
        })
        : 0;

    return { staffCount, serviceCount, branchCount, appointmentsThisMonth };
};

export interface LimitCheck {
    allowed: boolean;
    reason?: string;
    current: number;
    limit: number;
    unlimited: boolean;
}

const check = (current: number, limit: number, label: string): LimitCheck => {
    if (isUnlimited(limit)) return { allowed: true, current, limit, unlimited: true };
    const allowed = current < limit;
    return {
        allowed,
        current,
        limit,
        unlimited: false,
        reason: allowed ? undefined : `${label} limit reached (${current}/${limit}). Upgrade your plan to add more.`,
    };
};

const NO_SUBSCRIPTION: LimitCheck = {
    allowed: false,
    reason: 'No active subscription. Subscribe to manage staff and services.',
    current: 0,
    limit: 0,
    unlimited: false,
};

export const canAddStaff = async (providerId: ObjectIdLike): Promise<LimitCheck> => {
    const sub = await getActiveSubscription(providerId);
    if (!isSubscriptionActive(sub)) return NO_SUBSCRIPTION;
    const tier = TIERS[sub!.tier as TierKey];
    const usage = await getUsageSnapshot(providerId);
    return check(usage.staffCount, tier.maxStaff, 'Staff');
};

export const canAddService = async (providerId: ObjectIdLike): Promise<LimitCheck> => {
    const sub = await getActiveSubscription(providerId);
    if (!isSubscriptionActive(sub)) return NO_SUBSCRIPTION;
    const tier = TIERS[sub!.tier as TierKey];
    const usage = await getUsageSnapshot(providerId);
    return check(usage.serviceCount, tier.maxServices, 'Service');
};

export const canAddBranch = async (providerId: ObjectIdLike): Promise<LimitCheck> => {
    const sub = await getActiveSubscription(providerId);
    if (!isSubscriptionActive(sub)) return NO_SUBSCRIPTION;
    const tier = TIERS[sub!.tier as TierKey];
    const usage = await getUsageSnapshot(providerId);
    return check(usage.branchCount, tier.maxBranches, 'Branch');
};

export const canCreateAppointment = async (providerId: ObjectIdLike): Promise<LimitCheck> => {
    const tier = await getTierForProvider(providerId);
    const usage = await getUsageSnapshot(providerId);
    return check(usage.appointmentsThisMonth, tier.monthlyAppointments, 'Monthly appointment');
};

/**
 * Non-essential reminder SMS (e.g. "your turn is near") are a paid feature.
 * Only tiers with `priorityReminders = true` may fall back to SMS when Telegram is unavailable.
 * Essential messages (OTP, booking confirmation for customers without Telegram) are not gated.
 */
export const canSendReminderSms = async (providerId: ObjectIdLike): Promise<boolean> => {
    const tier = await getTierForProvider(providerId);
    return tier.priorityReminders === true;
};

/**
 * Telegram Mini App is a paid feature — STARTER tier is excluded.
 */
export const canUseTelegramMiniApp = async (providerId: ObjectIdLike): Promise<boolean> => {
    const tier = await getTierForProvider(providerId);
    return tier.telegramMiniApp === true;
};

/**
 * Returns provider IDs that currently have an active paid subscription.
 * Used to hide services from lapsed/unpaid providers in customer listings.
 * PAST_DUE is included — the period hasn't ended, they're in grace.
 */
/**
 * Provider IDs allowed in the public catalogue, or null when no restriction
 * applies. Returning null rather than "every id" keeps callers from having to
 * materialise the full provider list, and forces each one to decide explicitly
 * how an absent gate is applied.
 *
 * Note this only ever matches providers that HAVE a subscription record — a
 * provider onboarded without one is excluded exactly like an expired one.
 */
export const getActiveSubscribedProviderIds = async (): Promise<Types.ObjectId[] | null> => {
    if (!REQUIRE_ACTIVE_SUBSCRIPTION) return null;
    const subs = await Subscription.find({
        status: { $in: ['ACTIVE', 'PAST_DUE'] },
        currentPeriodEnd: { $gt: new Date() },
    }).select('providerId').lean();
    return subs.map(s => s.providerId);
};

/**
 * Returns provider IDs whose current tier allows Telegram Mini App access.
 * Used to filter service listings shown inside the Telegram app.
 */
export const getTelegramEligibleProviderIds = async (): Promise<Types.ObjectId[] | null> => {
    if (!REQUIRE_ACTIVE_SUBSCRIPTION) return null;
    const eligibleTiers: TierKey[] = (Object.keys(TIERS) as TierKey[]).filter(k => TIERS[k].telegramMiniApp);
    const subs = await Subscription.find({
        tier: { $in: eligibleTiers },
        status: 'ACTIVE',
        currentPeriodEnd: { $gt: new Date() },
    }).select('providerId').lean();
    return subs.map(s => s.providerId);
};

export const expireOverdueSubscriptions = async (): Promise<number> => {
    const now = new Date();
    const result = await Subscription.updateMany(
        { status: 'ACTIVE', currentPeriodEnd: { $lt: now } },
        { $set: { status: 'EXPIRED' as SubscriptionStatus } }
    );
    if (result.modifiedCount > 0) {
        await cacheService.invalidateServiceList('services:list:*');
    }
    return result.modifiedCount;
};
