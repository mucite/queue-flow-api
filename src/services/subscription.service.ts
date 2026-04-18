import { Types } from 'mongoose';
import Subscription, { ISubscription, SubscriptionStatus } from '../models/Subscription.js';
import Service from '../models/Service.js';
import User from '../models/User.js';
import Appointment from '../models/Appointment.js';
import { TIERS, TierKey, isUnlimited, Tier } from '../config/tiers.js';

type ObjectIdLike = Types.ObjectId | string;

export const getActiveSubscription = async (providerId: ObjectIdLike): Promise<ISubscription | null> => {
    return Subscription.findOne({ providerId });
};

export const getTierForProvider = async (providerId: ObjectIdLike): Promise<Tier> => {
    const sub = await Subscription.findOne({ providerId }).lean();
    const tierKey: TierKey = (sub?.tier as TierKey) || 'STARTER';
    return TIERS[tierKey];
};

export const isSubscriptionActive = (sub: ISubscription | null | undefined): boolean => {
    if (!sub) return false;
    if (sub.status === 'CANCELLED' || sub.status === 'EXPIRED') return false;
    return sub.currentPeriodEnd.getTime() > Date.now();
};

export const activateOrExtend = async (
    providerId: ObjectIdLike,
    tier: TierKey,
    months: number,
    opts?: { paymentId?: ObjectIdLike; grantedBy?: ObjectIdLike; notes?: string }
): Promise<ISubscription> => {
    const existing = await Subscription.findOne({ providerId });
    const now = new Date();
    const baseStart = existing && existing.currentPeriodEnd > now ? existing.currentPeriodEnd : now;
    const newEnd = new Date(baseStart.getTime() + months * 30 * 24 * 60 * 60 * 1000);
    const isFirstRealPayment = !!opts?.paymentId && (!existing || !existing.firstPaidAt);

    const update: Partial<ISubscription> = {
        tier,
        status: 'ACTIVE' as SubscriptionStatus,
        currentPeriodStart: existing ? existing.currentPeriodStart : now,
        currentPeriodEnd: newEnd,
        cancelAtPeriodEnd: false,
        lastPaymentId: opts?.paymentId as any,
        grantedBy: opts?.grantedBy as any,
        notes: opts?.notes,
        ...(isFirstRealPayment && { firstPaidAt: now }),
    };

    if (!existing) {
        return Subscription.create({ providerId, ...update });
    }

    Object.assign(existing, update);
    await existing.save();
    return existing;
};

export const REFUND_WINDOW_DAYS = 14;

export const getRefundEligibility = (sub: ISubscription | null | undefined): { eligible: boolean; eligibleUntil?: Date } => {
    if (!sub || !sub.firstPaidAt || sub.refundedAt) return { eligible: false };
    const eligibleUntil = new Date(sub.firstPaidAt.getTime() + REFUND_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    return { eligible: eligibleUntil.getTime() > Date.now(), eligibleUntil };
};

export const grantTrial = async (
    providerId: ObjectIdLike,
    tier: TierKey,
    trialDays: number,
    grantedBy?: ObjectIdLike
): Promise<ISubscription> => {
    const now = new Date();
    const end = new Date(now.getTime() + trialDays * 24 * 60 * 60 * 1000);
    const existing = await Subscription.findOne({ providerId });
    if (existing) {
        existing.tier = tier;
        existing.status = 'TRIALING';
        existing.currentPeriodStart = now;
        existing.currentPeriodEnd = end;
        existing.trialEndsAt = end;
        existing.grantedBy = grantedBy as any;
        await existing.save();
        return existing;
    }
    return Subscription.create({
        providerId,
        tier,
        status: 'TRIALING',
        currentPeriodStart: now,
        currentPeriodEnd: end,
        trialEndsAt: end,
        grantedBy,
    });
};

export const cancelAtPeriodEnd = async (providerId: ObjectIdLike) => {
    return Subscription.findOneAndUpdate(
        { providerId },
        { cancelAtPeriodEnd: true },
        { new: true }
    );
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
    const branchCount = branches.size || 1;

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

export const canAddStaff = async (providerId: ObjectIdLike): Promise<LimitCheck> => {
    const tier = await getTierForProvider(providerId);
    const usage = await getUsageSnapshot(providerId);
    return check(usage.staffCount, tier.maxStaff, 'Staff');
};

export const canAddService = async (providerId: ObjectIdLike): Promise<LimitCheck> => {
    const tier = await getTierForProvider(providerId);
    const usage = await getUsageSnapshot(providerId);
    return check(usage.serviceCount, tier.maxServices, 'Service');
};

export const canAddBranch = async (providerId: ObjectIdLike): Promise<LimitCheck> => {
    const tier = await getTierForProvider(providerId);
    const usage = await getUsageSnapshot(providerId);
    return check(usage.branchCount, tier.maxBranches, 'Branch');
};

export const canCreateAppointment = async (providerId: ObjectIdLike): Promise<LimitCheck> => {
    const tier = await getTierForProvider(providerId);
    const usage = await getUsageSnapshot(providerId);
    return check(usage.appointmentsThisMonth, tier.monthlyAppointments, 'Monthly appointment');
};

export const expireOverdueSubscriptions = async (): Promise<number> => {
    const now = new Date();
    const result = await Subscription.updateMany(
        { status: { $in: ['ACTIVE', 'TRIALING'] }, currentPeriodEnd: { $lt: now } },
        { $set: { status: 'EXPIRED' as SubscriptionStatus } }
    );
    return result.modifiedCount;
};
