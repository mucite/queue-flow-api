import { Request, Response } from 'express';
import crypto from 'crypto';
import { Types } from 'mongoose';
import User from '../models/User.js';
import Subscription from '../models/Subscription.js';
import SubscriptionPayment from '../models/SubscriptionPayment.js';
import { initializePayment, verifyPayment, generateTxRef, sanitizeChapaDescription } from '../services/chapa.service.js';
import {
    activateOrExtend,
    getActiveSubscription,
    getTierForProvider,
    getUsageSnapshot,
    isSubscriptionActive,
    recomputeSubscriptionFromPayments,
} from '../services/subscription.service.js';
import { TIERS, TierKey, listTiers, computeBillingAmount, monthlyPriceFor, branchesFor, branchesToBuy, smsAllowanceFor } from '../config/tiers.js';
import { FRONTEND_URL } from '../config/env.js';
import { logAudit, getClientIp } from '../utils/audit.js';
import { notifyOwner, ADMIN_URL } from '../services/ownerMail.service.js';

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
        res.json({
            subscription: sub,
            active: isSubscriptionActive(sub),
            tier,
            // What this subscription actually covers and costs, branches included
            plan: {
                branches: branchesFor(tier.key, sub?.branches),
                smsPerMonth: smsAllowanceFor(tier.key, sub?.branches),
                monthlyPriceEtb: monthlyPriceFor(tier.key, sub?.branches),
            },
            usage,
            preferredTier: user?.preferredTier,
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

/**
 * Whether Chapa's verification is a payment in full for this order: a success,
 * in birr, for at least the amount the plan costs. A success on its own is not
 * enough — the amount checked is the one Chapa took, not the one requested.
 */
const isPaidInFull = (data: { status: string; amount: number | string; currency: string }, expected: number): boolean =>
    data.status === 'success'
    && String(data.currency).toUpperCase() === 'ETB'
    && Number(data.amount) + 0.005 >= expected;

export const initializeSubscriptionPayment = async (req: AuthRequest, res: Response) => {
    try {
        const { tier, months } = req.body as { tier: TierKey; months?: number };
        const branches = TIERS[tier] ? branchesToBuy(tier, req.body?.branches) : undefined;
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
        // Enterprise is priced per contract: there is no amount to charge online
        if (tierDef.priceEtb <= 0) {
            return res.status(400).json({ message: 'This plan is priced per contract. Contact us to set it up.', code: 'CONTACT_SALES' });
        }

        // A cheaper plan while the current one runs is booked as the next term
        // (it starts when the current period ends). Refuse it up front when the
        // business is bigger than that plan allows, or already has a next term.
        const existing = await getActiveSubscription(req.user.id);
        if (existing && isSubscriptionActive(existing) && !existing.refundedAt) {
            const currentPrice = TIERS[existing.tier as TierKey] ? monthlyPriceFor(existing.tier as TierKey, existing.branches) : 0;
            const newPrice = monthlyPriceFor(tier, branches);
            const isDowngrade = currentPrice > 0 && newPrice > 0 && newPrice < currentPrice;
            if (isDowngrade) {
                if (existing.nextTier && existing.nextTier !== tier) {
                    return res.status(400).json({
                        message: 'You already have a different plan booked to start when this one ends.',
                        code: 'NEXT_TERM_EXISTS',
                        nextTier: existing.nextTier,
                        startsAt: existing.currentPeriodEnd,
                    });
                }
                const usage = await getUsageSnapshot(req.user.id);
                const over = ([
                    ['staff', usage.staffCount, tierDef.maxStaff],
                    ['services', usage.serviceCount, tierDef.maxServices],
                    ['branches', usage.branchCount, branchesFor(tier, branches)],
                ] as const)
                    .filter(([, current, limit]) => limit !== -1 && current > limit)
                    .map(([what, current, limit]) => ({ what, current, limit, removeCount: current - limit }));
                if (over.length > 0) {
                    return res.status(400).json({
                        message: 'Your business is bigger than this plan allows. Remove the extra items first.',
                        code: 'OVER_PLAN_LIMITS',
                        over,
                    });
                }
            }
        }

        // Multi-Branch: 9,500 covers three branches, each one more is 3,000 a month
        const amount = computeBillingAmount(monthlyPriceFor(tier, branches), m);
        const txRef = generateTxRef();

        const payment = await SubscriptionPayment.create({
            providerId: req.user.id,
            tier,
            months: m,
            ...(branches ? { branches } : {}),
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
                    description: sanitizeChapaDescription(`${tierDef.label} plan ${m} month${branches ? ` ${branches} branches` : ''}`),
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
        if (status === 'success' && isPaidInFull(verification.data, payment.amount)) {
            payment.chapaReference = verification.data.reference;
            await payment.save();
            await finalizeSubscriptionPayment(payment);
            return res.json({ message: 'Subscription activated' });
        }

        if (verification.data.status === 'success') {
            // Chapa took money, but not the plan's price in birr: kept for a person to look at
            console.error(`[Subscription] underpaid or wrong currency on ${txRef}: got ${verification.data.amount} ${verification.data.currency}, expected ${payment.amount} ETB`);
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
                if (isPaidInFull(verification.data, payment.amount)) {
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
        branches: payment.branches,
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

    void User.findById(payment.providerId).select('businessName phone').lean()
        .then(provider => {
            const name = provider?.businessName || 'A provider';
            return notifyOwner({
                subject: `Payment: ${payment.amount} ETB from ${name}`,
                title: `${payment.amount} ETB received`,
                intro: `${name} paid for the ${payment.tier} plan through Chapa.`,
                rows: [
                    ['Business', name],
                    ['Amount', `${payment.amount} ETB`],
                    ['Plan', `${payment.tier}, ${payment.months} month${payment.months === 1 ? '' : 's'}`],
                    ['Active until', sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd).toISOString().slice(0, 10) : '-'],
                    ['Phone', provider?.phone || '-'],
                    ['Chapa reference', String(payment.chapaReference)],
                ],
                action: { label: 'View subscriptions', url: `${ADMIN_URL}/subscriptions` },
            });
        })
        .catch(err => console.error('[owner-mail] payment notice failed:', err));
}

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
        const { providerId, tier, months = 3, amount, notes } = req.body as { providerId: string; tier: TierKey; months?: number; amount?: number; notes?: string };
        if (!providerId || !tier || !TIERS[tier]) return res.status(400).json({ message: 'Invalid input' });
        // The same terms as online: 3, 6 or 12 months, never less than 3
        const m = Number(months);
        if (![3, 6, 12].includes(m)) {
            return res.status(400).json({ message: 'months must be 3, 6, or 12' });
        }
        const branches = branchesToBuy(tier, req.body?.branches);
        const finalAmount = Number(amount) > 0 ? Number(amount) : computeBillingAmount(monthlyPriceFor(tier, branches), m);
        // Enterprise has no list price: its amount must be the one agreed, never zero
        if (finalAmount <= 0) {
            return res.status(400).json({ message: 'Enter the amount agreed for this plan.' });
        }

        const payment = await SubscriptionPayment.create({
            providerId,
            tier,
            months: m,
            ...(branches ? { branches } : {}),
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
            branches,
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
