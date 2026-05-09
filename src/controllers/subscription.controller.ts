import { Request, Response } from 'express';
import crypto from 'crypto';
import { Types } from 'mongoose';
import User from '../models/User.js';
import Subscription from '../models/Subscription.js';
import SubscriptionPayment from '../models/SubscriptionPayment.js';
import { initializePayment, verifyPayment, refundPayment, generateTxRef, sanitizeChapaDescription } from '../services/chapa.service.js';
import {
    activateOrExtend,
    getActiveSubscription,
    getTierForProvider,
    getUsageSnapshot,
    scheduleTierChange,
    isSubscriptionActive,
    getRefundEligibility,
    recomputeSubscriptionFromPayments,
    REFUND_WINDOW_DAYS,
} from '../services/subscription.service.js';
import { TIERS, TierKey, listTiers, computeBillingAmount } from '../config/tiers.js';
import { FRONTEND_URL } from '../config/env.js';
import { logAudit, getClientIp } from '../utils/audit.js';
import { cacheService } from '../services/cache.service.js';

interface AuthRequest extends Request {
    user?: any;
}

export const listPublicTiers = async (_req: Request, res: Response) => {
    res.json({ tiers: listTiers() });
};

export const getMySubscription = async (req: AuthRequest, res: Response) => {
    try {
        const [sub, usage, user] = await Promise.all([
            getActiveSubscription(req.user.id),
            getUsageSnapshot(req.user.id),
            User.findById(req.user.id).select('preferredTier').lean(),
        ]);
        const tier = sub ? TIERS[sub.tier] : TIERS.STARTER;
        const refund = getRefundEligibility(sub);
        res.json({
            subscription: sub,
            active: isSubscriptionActive(sub),
            tier,
            usage,
            preferredTier: user?.preferredTier,
            refund: {
                windowDays: REFUND_WINDOW_DAYS,
                eligible: refund.eligible,
                eligibleUntil: refund.eligibleUntil,
            },
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const initializeSubscriptionPayment = async (req: AuthRequest, res: Response) => {
    try {
        const { tier, months } = req.body as { tier: TierKey; months?: number };
        if (!tier || !TIERS[tier]) {
            return res.status(400).json({ message: 'Invalid tier' });
        }
        const VALID_MONTHS = [3, 6, 12] as const;
        const m = Number(months);
        if (!VALID_MONTHS.includes(m as 3 | 6 | 12)) {
            return res.status(400).json({ message: 'months must be 3, 6, or 12' });
        }

        const user = await User.findById(req.user.id).select('firstName fatherName email phone businessName').lean();
        if (!user) return res.status(404).json({ message: 'User not found' });

        const tierDef = TIERS[tier];

        const existing = await getActiveSubscription(req.user.id);
        if (existing && isSubscriptionActive(existing) && !existing.refundedAt) {
            const currentPrice = TIERS[existing.tier as TierKey]?.priceEtb ?? 0;
            if (currentPrice > 0 && tierDef.priceEtb > 0 && tierDef.priceEtb < currentPrice) {
                return res.status(400).json({
                    message: 'Your current plan is still active. To move to a cheaper plan, schedule the change — it will take effect when your current period ends.',
                    code: 'DOWNGRADE_BLOCKED',
                    scheduleEndpoint: '/subscriptions/schedule-tier-change',
                    currentTier: existing.tier,
                    currentPeriodEnd: existing.currentPeriodEnd,
                });
            }
        }

        const amount = computeBillingAmount(tierDef.priceEtb, m);
        const txRef = generateTxRef();

        const payment = await SubscriptionPayment.create({
            providerId: req.user.id,
            tier,
            months: m,
            amount,
            chapaReference: txRef,
            status: 'PENDING',
        });

        let chapa;
        try {
            chapa = await initializePayment({
                amount,
                email: user.email || `${user.phone}@placeholder.com`,
                txRef,
                firstName: user.firstName,
                lastName: user.fatherName,
                phone: user.phone,
                returnUrl: `${FRONTEND_URL}/payment-success?paymentId=${payment._id}`,
                customization: {
                    title: 'Subscription',
                    description: sanitizeChapaDescription(`${tierDef.label} plan ${m} month`),
                },
            });
        } catch (chapaErr: any) {
            payment.status = 'FAILED';
            await payment.save();
            throw chapaErr;
        }

        payment.chapaCheckoutUrl = chapa.data.checkout_url;
        await payment.save();

        void logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'SUBSCRIPTION_INIT',
            resource: 'SubscriptionPayment',
            resourceId: payment._id,
            details: { tier, months: m, amount },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
        });

        res.json({
            paymentId: payment._id,
            amount,
            tier,
            months: m,
            chapaCheckoutUrl: chapa.data.checkout_url,
            txRef,
        });
    } catch (err: any) {
        console.error('[Subscription] initialize error:', err);
        res.status(500).json({ message: err.message || 'Failed to initialize subscription payment' });
    }
};

export const chapaWebhook = async (req: Request, res: Response) => {
    try {
        const webhookSecret = process.env.CHAPA_WEBHOOK_SECRET;
        if (webhookSecret) {
            const signature = (req.headers['chapa-signature'] || req.headers['x-chapa-signature']) as string | undefined;
            const rawBody = (req as any).rawBody as Buffer | undefined;
            if (!signature || !rawBody) {
                return res.status(401).json({ message: 'Missing webhook signature' });
            }
            const expected = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
            if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
                return res.status(401).json({ message: 'Invalid webhook signature' });
            }
        }

        const { trx_ref, tx_ref, status } = req.body;
        const txRef = trx_ref || tx_ref;
        if (!txRef) return res.status(400).json({ message: 'Transaction reference missing' });

        const payment = await SubscriptionPayment.findOne({ chapaReference: txRef });
        if (!payment) return res.status(404).json({ message: 'Payment not found' });
        if (payment.status === 'COMPLETED') return res.json({ message: 'Already processed' });

        const verification = await verifyPayment(txRef);
        if (verification.data.status === 'success' && status === 'success') {
            payment.chapaReference = verification.data.reference;
            await payment.save();
            await finalizeSubscriptionPayment(payment);
            return res.json({ message: 'Subscription activated' });
        }

        payment.status = 'FAILED';
        await payment.save();
        return res.json({ message: 'Payment verification failed' });
    } catch (err: any) {
        console.error('[Subscription] webhook error:', err);
        res.status(500).json({ message: err.message });
    }
};

export const getMyPaymentHistory = async (req: AuthRequest, res: Response) => {
    try {
        const payments = await SubscriptionPayment.find({
            providerId: req.user.id,
            status: { $in: ['COMPLETED', 'REFUNDED'] },
        }).sort({ paidAt: -1 }).lean();
        res.json({ payments });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const checkSubscriptionPaymentStatus = async (req: AuthRequest, res: Response) => {
    try {
        const { paymentId } = req.params;
        const payment = await SubscriptionPayment.findById(paymentId);
        if (!payment) return res.status(404).json({ message: 'Payment not found' });
        if (String(payment.providerId) !== String(req.user.id)) {
            return res.status(403).json({ message: 'Forbidden' });
        }

        if (payment.status === 'PENDING') {
            try {
                const verification = await verifyPayment(payment.chapaReference);
                if (verification.data.status === 'success') {
                    payment.chapaReference = verification.data.reference;
                    await payment.save();
                    await finalizeSubscriptionPayment(payment);
                }
            } catch (err: any) {
                console.error('[Subscription] verify error:', err.message);
            }
        }

        const fresh = await SubscriptionPayment.findById(paymentId).lean();
        res.json({
            status: fresh?.status,
            tier: fresh?.tier,
            months: fresh?.months,
            amount: fresh?.amount,
            paidAt: fresh?.paidAt,
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

async function finalizeSubscriptionPayment(payment: any) {
    const claimed = await SubscriptionPayment.findOneAndUpdate(
        { _id: payment._id, status: 'PENDING' },
        { $set: { status: 'PROCESSING' } }
    );
    if (!claimed) return;

    const sub = await activateOrExtend(payment.providerId, payment.tier, payment.months, {
        paymentId: payment._id,
    });

    payment.status = 'COMPLETED';
    payment.paidAt = new Date();
    payment.subscriptionId = sub._id as Types.ObjectId;
    await payment.save();

    void logAudit({
        userId: payment.providerId,
        userRole: 'PROVIDER',
        action: 'SUBSCRIPTION_ACTIVATE',
        resource: 'Subscription',
        resourceId: sub._id,
        details: { tier: payment.tier, months: payment.months, amount: payment.amount },
        status: 'SUCCESS',
    });
}

export const requestRefund = async (req: AuthRequest, res: Response) => {
    try {
        const sub = await getActiveSubscription(req.user.id);
        if (!sub) return res.status(404).json({ message: 'No subscription found' });

        const refund = getRefundEligibility(sub);
        if (!refund.eligible) {
            return res.status(400).json({
                message: `Refund window has closed. Refunds are available within ${REFUND_WINDOW_DAYS} days of first payment.`,
            });
        }

        const payment = await SubscriptionPayment.findOne({
            providerId: req.user.id,
            status: 'COMPLETED',
            manualPayment: { $ne: true },
        }).sort({ paidAt: -1 });
        if (!payment) return res.status(404).json({ message: 'No completed payment to refund' });

        let chapaRefundId: string | undefined;
        let chapaStatus: string | undefined;
        try {
            const chapaRes = await refundPayment(
                payment.chapaReference,
                payment.amount,
                `14-day money-back guarantee — subscription ${sub.tier}`
            );
            chapaRefundId = chapaRes.data?.refund_id;
            chapaStatus = chapaRes.data?.status;
        } catch (chapaErr: any) {
            console.error('[Subscription] Chapa refund failed:', chapaErr.message);
            return res.status(502).json({
                message: chapaErr.message || 'Payment gateway refund failed. Please try again shortly.',
            });
        }

        const refundedAt = new Date();
        payment.status = 'REFUNDED';
        payment.refundedAt = refundedAt;
        if (chapaRefundId) payment.refundReference = chapaRefundId;
        await payment.save();

        sub.status = 'CANCELLED';
        sub.refundedAt = refundedAt;
        await sub.save();
        await cacheService.invalidateServiceList('services:list:*');

        void logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'SUBSCRIPTION_REFUND_REQUESTED',
            resource: 'Subscription',
            resourceId: sub._id,
            details: {
                tier: sub.tier,
                amount: payment.amount,
                paymentId: payment._id,
                chapaReference: payment.chapaReference,
                chapaRefundId,
                chapaStatus,
            },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
        });

        res.json({
            message: chapaStatus === 'success'
                ? 'Refund issued. It will land in your account within Chapa\'s standard timeline.'
                : 'Refund submitted. Chapa will process it within 1-2 business days.',
            subscription: sub,
            payment: {
                id: payment._id,
                amount: payment.amount,
                chapaReference: payment.chapaReference,
                refundReference: chapaRefundId,
            },
        });
    } catch (err: any) {
        console.error('[Subscription] refund error:', err);
        res.status(500).json({ message: err.message || 'Failed to request refund' });
    }
};

export const scheduleMyTierChange = async (req: AuthRequest, res: Response) => {
    try {
        const { tier } = req.body as { tier: TierKey };
        if (!tier || !TIERS[tier]) return res.status(400).json({ message: 'Invalid tier' });
        const sub = await scheduleTierChange(req.user.id, tier);
        if (!sub) return res.status(404).json({ message: 'No subscription found' });
        res.json({ subscription: sub });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const adminListSubscriptions = async (_req: AuthRequest, res: Response) => {
    try {
        const subs = await Subscription.find({})
            .populate('providerId', 'firstName fatherName businessName phone email')
            .sort({ currentPeriodEnd: 1 })
            .lean();
        res.json({ items: subs });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const adminRecordManualPayment = async (req: AuthRequest, res: Response) => {
    try {
        const { providerId, tier, months = 1, amount, notes } = req.body as { providerId: string; tier: TierKey; months?: number; amount?: number; notes?: string };
        if (!providerId || !tier || !TIERS[tier]) return res.status(400).json({ message: 'Invalid input' });
        const m = Math.max(1, Math.min(12, Number(months) || 1));
        const finalAmount = Number(amount) > 0 ? Number(amount) : computeBillingAmount(TIERS[tier].priceEtb, m);

        const payment = await SubscriptionPayment.create({
            providerId,
            tier,
            months: m,
            amount: finalAmount,
            chapaReference: `manual_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            status: 'COMPLETED',
            paidAt: new Date(),
            manualPayment: true,
            manualNotes: notes,
            recordedBy: req.user.id,
        });

        const sub = await activateOrExtend(providerId, tier, m, {
            paymentId: payment._id,
            grantedBy: req.user.id,
            notes,
        });
        payment.subscriptionId = sub._id as Types.ObjectId;
        await payment.save();

        void logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'SUBSCRIPTION_MANUAL_PAYMENT',
            resource: 'Subscription',
            resourceId: sub._id,
            details: { providerId, tier, months: m, amount: finalAmount, notes },
        });

        res.json({ subscription: sub, payment });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const adminRecomputeSubscription = async (req: AuthRequest, res: Response) => {
    try {
        const providerId = String(req.params.providerId);
        const sub = await recomputeSubscriptionFromPayments(providerId);
        if (!sub) return res.status(404).json({ message: 'No completed payments to replay' });

        void logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'SUBSCRIPTION_RECOMPUTE',
            resource: 'Subscription',
            resourceId: sub._id,
            details: {
                providerId,
                tier: sub.tier,
                status: sub.status,
                currentPeriodEnd: sub.currentPeriodEnd,
            },
        });

        res.json({ subscription: sub });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const adminGetProviderSubscription = async (req: AuthRequest, res: Response) => {
    try {
        const providerId = String(req.params.providerId);
        const [sub, usage, tier] = await Promise.all([
            getActiveSubscription(providerId),
            getUsageSnapshot(providerId),
            getTierForProvider(providerId),
        ]);
        res.json({
            subscription: sub,
            active: isSubscriptionActive(sub),
            tier,
            usage,
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};
