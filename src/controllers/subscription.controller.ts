import { Request, Response } from 'express';
import ProviderSubscription from '../models/ProviderSubscription.js';
import SubscriptionPayment from '../models/SubscriptionPayment.js';
import User from '../models/User.js';
import { sendToUser } from '../utils/eventBus.js';
import { invalidateProviderStatus } from '../utils/providerStatusCache.js';
import { initializePayment, verifyPayment, generateTxRef, sanitizeChapaDescription } from '../services/chapa.service.js';
import { sendSMS } from '../services/sms.service.js';
import { getProviderSubscription, getProviderUsageStats, invalidateSubscriptionCache } from '../utils/subscriptionLimits.js';
import {
    SubscriptionTier,
    getTierPrice,
    getTierConfig,
    SUBSCRIPTION_CONFIG,
    isValidTierTransition,
    isUpgrade,
    isDowngrade,
    TRANSITION_RULES
} from '../config/subscription.config.js';
import { t } from '../utils/i18n.js';

const parsePeriod = (period: string) => {
    const [yearStr, monthStr] = period.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    if (!year || !month || month < 1 || month > 12) return null;
    return { year, month };
};

/**
 * Get tier configurations (public endpoint)
 * Returns pricing, limits, and features for all tiers
 */
export const getTierConfigurations = async (req: Request, res: Response) => {
    try {
        const tiers = Object.keys(SUBSCRIPTION_CONFIG).map((tierName) => {
            const tier = tierName as SubscriptionTier;
            const config = getTierConfig(tier);

            return {
                name: tier,
                price: config.pricing.monthly,
                currency: config.pricing.currency,
                limits: config.limits,
                features: config.features,
                isActive: config.isActive
            };
        }).filter(tier => tier.isActive); // Only return active tiers

        res.json({
            tiers,
            transitionRules: TRANSITION_RULES
        });
    } catch (error: any) {
        console.error('Get tier configurations error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get current subscription and usage stats for a provider
 */
export const getMySubscription = async (req: Request, res: Response) => {
    try {
        const providerId = (req as any).user?.id;
        if (!providerId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const [subscription, usageStats] = await Promise.all([
            getProviderSubscription(providerId),
            getProviderUsageStats(providerId)
        ]);

        res.json({
            subscription,
            usage: usageStats
        });
    } catch (error: any) {
        console.error('Get my subscription error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Check subscription payment status
 */
export const checkPaymentStatus = async (req: Request, res: Response) => {
    try {
        const { paymentId } = req.params;
        const providerId = (req as any).user?.id;

        const payment = await SubscriptionPayment.findById(paymentId);
        if (!payment) {
            return res.status(404).json({ message: 'Payment not found' });
        }

        // Verify user owns this payment
        if (String(payment.userId) !== String(providerId)) {
            return res.status(403).json({ message: 'Forbidden' });
        }

        // If already completed, return status
        if (payment.status === 'COMPLETED') {
            const subscription = await ProviderSubscription.findById(payment.subscriptionId);
            return res.json({
                status: 'COMPLETED',
                subscriptionId: subscription?._id,
                tier: subscription?.tier,
                period: payment.period,
                amount: payment.amount,
                completedAt: payment.completedAt
            });
        }

        // If pending, try to verify with Chapa
        if (payment.status === 'PENDING') {
            try {
                const verification = await verifyPayment(payment.chapaReference);

                if (verification.status === 'success' && verification.data?.status === 'success') {
                    // Update payment status
                    payment.status = 'COMPLETED';
                    payment.chapaResponse = verification;
                    payment.completedAt = new Date();
                    await payment.save();

                    // Update subscription to ACTIVE
                    const subscription = await ProviderSubscription.findById(payment.subscriptionId);
                    if (subscription) {
                        const now = new Date();

                        // Set expiration to exactly 30 days from payment (not calendar month)
                        const expiresAt = new Date(now);
                        expiresAt.setDate(expiresAt.getDate() + 30);

                        subscription.status = 'ACTIVE';
                        subscription.paymentId = payment._id;
                        subscription.txId = payment.chapaReference;
                        subscription.paidAt = now;
                        subscription.expiresAt = expiresAt;
                        subscription.paidAmount = payment.amount;
                        await subscription.save();

                        await invalidateProviderStatus(providerId);
                        await invalidateSubscriptionCache(providerId);

                        sendToUser(providerId, 'subscription-paid', {
                            subscriptionId: subscription._id,
                            tier: subscription.tier,
                            period: subscription.period,
                            amount: payment.amount
                        });

                        return res.json({
                            status: 'COMPLETED',
                            subscriptionId: subscription._id,
                            tier: subscription.tier,
                            period: payment.period,
                            amount: payment.amount,
                            completedAt: payment.completedAt,
                            expiresAt: subscription.expiresAt
                        });
                    }
                } else {
                    payment.status = 'FAILED';
                    payment.chapaResponse = verification;
                    payment.failedAt = new Date();
                    await payment.save();

                    const subscription = await ProviderSubscription.findById(payment.subscriptionId);
                    if (subscription && subscription.status === 'PENDING') {
                        subscription.status = 'EXPIRED';
                        await subscription.save();
                    }

                    return res.json({
                        status: 'FAILED',
                        message: 'Payment was not completed',
                        period: payment.period,
                        amount: payment.amount
                    });
                }
            } catch (verifyError) {
                console.error('Chapa verification error:', verifyError);
            }
        }

        res.json({
            status: payment.status,
            period: payment.period,
            amount: payment.amount,
            expiresAt: payment.expiresAt
        });
    } catch (error: any) {
        console.error('Check payment status error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Admin: List all subscriptions (for monitoring)
 */
export const listAllSubscriptions = async (req: Request, res: Response) => {
    try {
        const { period, tier, status } = req.query;
        const query: any = {};
        if (period) query.period = period;
        if (tier) query.tier = tier;
        if (status) query.status = status;

        const subscriptions = await ProviderSubscription.find(query)
            .sort({ createdAt: -1 })
            .populate('providerId', 'firstName fatherName phone email businessName')
            .limit(100)
            .lean();

        const validSubscriptions = subscriptions.filter(sub => sub.providerId !== null);

        res.json(validSubscriptions);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

/**
 * Admin: Generate monthly paid tier invoices (auto-renew for STANDARD and PRO)
 */
export const generateMonthlyInvoices = async (req: Request, res: Response) => {
    try {
        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

        const lastMonth = new Date(now);
        lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1);
        const lastPeriod = `${lastMonth.getUTCFullYear()}-${String(lastMonth.getUTCMonth() + 1).padStart(2, '0')}`;

        const lastMonthPaidSubs = await ProviderSubscription.find({
            period: lastPeriod,
            tier: { $in: ['PROFESSIONAL', 'ENTERPRISE'] },
            status: 'ACTIVE',
            autoRenew: true
        });

        const created: any[] = [];

        for (const oldSub of lastMonthPaidSubs) {
            const existing = await ProviderSubscription.findOne({
                providerId: oldSub.providerId,
                period: currentPeriod
            });

            if (existing) continue;

            const tierPrice = getTierPrice(oldSub.tier);

            const newSub = await ProviderSubscription.create({
                providerId: oldSub.providerId,
                period: currentPeriod,
                tier: oldSub.tier,
                amount: tierPrice,
                status: 'PENDING',
                autoRenew: true
            });

            created.push(newSub);

            sendToUser(String(oldSub.providerId), 'subscription-invoice-created', {
                subscriptionId: newSub._id,
                tier: oldSub.tier,
                period: currentPeriod,
                amount: tierPrice
            });
        }

        res.status(201).json({
            period: currentPeriod,
            createdCount: created.length,
            message: `Generated ${created.length} subscription invoices (STANDARD/PRO) for ${currentPeriod}`
        });
    } catch (error: any) {
        console.error('Generate monthly invoices error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Admin: Grant free tier trial to a provider (STANDARD or PRO)
 */
export const grantTierTrial = async (req: Request, res: Response) => {
    try {
        const { providerId, tier = 'PROFESSIONAL', months = 1 } = req.body;

        if (!providerId) {
            return res.status(400).json({ message: 'providerId is required' });
        }

        if (!tier || !['PROFESSIONAL', 'ENTERPRISE'].includes(tier)) {
            return res.status(400).json({ message: 'tier must be STANDARD or PRO' });
        }

        const targetTier = tier as SubscriptionTier;

        const provider = await User.findById(providerId);
        if (!provider || provider.role !== 'PROVIDER') {
            return res.status(404).json({ message: 'Provider not found' });
        }

        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

        // Update or create a subscription-use exact 30 days per month
        const expiresAt = new Date(now);
        const daysToAdd = months * 30;
        expiresAt.setDate(expiresAt.getDate() + daysToAdd);

        const subscription = await ProviderSubscription.findOneAndUpdate(
            { providerId, period: currentPeriod },
            {
                tier: targetTier,
                amount: 0,
                paidAmount: 0,
                status: 'ACTIVE',
                paidAt: now,
                expiresAt,
                autoRenew: false
            },
            { new: true, upsert: true }
        );

        await invalidateProviderStatus(providerId);
        await invalidateSubscriptionCache(providerId);

        res.status(201).json({
            subscription,
            message: `Granted ${months} month(s) ${targetTier} trial to provider ${providerId}`
        });
    } catch (error: any) {
        console.error('Grant tier trial error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Upgrade provider to STANDARD tier
 */
export const upgradeToStandard = async (req: Request, res: Response) => {
    try {
        const providerId = (req as any).user?.id;
        if (!providerId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

        let subscription = await ProviderSubscription.findOne({
            providerId,
            period: currentPeriod
        });

        // Create subscription if doesn't exist
        if (!subscription) {
            subscription = await ProviderSubscription.create({
                providerId,
                period: currentPeriod,
                tier: 'STARTER',
                amount: 0,
                status: 'ACTIVE'
            });
        }

        if (subscription.tier === 'PROFESSIONAL' || subscription.tier === 'ENTERPRISE') {
            return res.status(400).json({ message: `Already on ${subscription.tier} plan` });
        }

        const standardSubscription = await ProviderSubscription.findOneAndUpdate(
            { providerId, period: currentPeriod },
            {
                tier: 'PROFESSIONAL',
                amount: getTierPrice('PROFESSIONAL'),
                status: 'PENDING',
                autoRenew: true
            },
            { new: true, upsert: true }
        );

        res.json({
            subscription: standardSubscription,
            message: 'Upgraded to STANDARD plan. Please complete payment to activate.'
        });
    } catch (error: any) {
        console.error('Upgrade to STANDARD error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Generic upgrade to any tier
 */
export const upgradeToTier = async (req: Request, res: Response) => {
    try {
        const providerId = (req as any).user?.id;
        if (!providerId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const { tier } = req.body;
        if (!tier || !['STARTER', 'PROFESSIONAL', 'ENTERPRISE'].includes(tier)) {
            return res.status(400).json({ message: 'Invalid tier. Must be STARTER, PROFESSIONAL, or ENTERPRISE' });
        }

        const targetTier = tier as SubscriptionTier;
        const now = new Date();

        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        let currentSubscription = await ProviderSubscription.findOne({
            providerId,
            period: currentPeriod
        });

        if (!currentSubscription) {
            currentSubscription = await ProviderSubscription.create({
                providerId,
                period: currentPeriod,
                tier: 'STARTER',
                amount: 0,
                status: 'ACTIVE'
            });
        }

        const currentTier = currentSubscription.tier;

        // Validate transition
        if (!isValidTierTransition(currentTier, targetTier)) {
            return res.status(400).json({ message: `Cannot transition from ${currentTier} to ${targetTier}` });
        }

        // Check if it's an upgrade
        if (!isUpgrade(currentTier, targetTier)) {
            return res.status(400).json({ message: `${targetTier} is not an upgrade from ${currentTier}. Use downgrade endpoint instead.` });
        }

        // Check if already on this tier with ACTIVE status
        if (currentTier === targetTier && currentSubscription.status === 'ACTIVE') {
            return res.status(400).json({ message: `Already on ${targetTier} plan` });
        }

        const tierPrice = getTierPrice(targetTier);
        const newStatus = tierPrice === 0 ? 'ACTIVE' : 'PENDING';

        // UPGRADE CREATES NEW BILLING PERIOD STARTING TODAY
        // Calculate new period as "YYYY-MM" for consistency, but expiresAt is what matters
        const newPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        const expiresAt = new Date(now);
        expiresAt.setDate(expiresAt.getDate() + 30); // Expires 30 days from today

        // Cancel any scheduled downgrade on current subscription
        if (currentSubscription.scheduledDowngradeTo) {
            currentSubscription.scheduledDowngradeTo = undefined;
            await currentSubscription.save();
        }

        // Update or create subscription with new billing period
        const updatedSubscription = await ProviderSubscription.findOneAndUpdate(
            { providerId, period: newPeriod },
            {
                tier: targetTier,
                amount: tierPrice,
                status: newStatus,
                autoRenew: true,
                scheduledDowngradeTo: undefined,
                ...(newStatus === 'ACTIVE' && {
                    paidAt: now,
                    expiresAt: tierPrice > 0 ? expiresAt : undefined // FREE tier doesn't expire
                }),
                ...(newStatus === 'PENDING' && {
                    expiresAt: expiresAt // Set expiry even for PENDING so it shows in UI
                })
            },
            { new: true, upsert: true }
        );

        if (newStatus === 'ACTIVE') {
            await invalidateProviderStatus(providerId);
            await invalidateSubscriptionCache(providerId);
        }

        res.json({
            subscription: updatedSubscription,
            message: tierPrice === 0
                ? `Upgraded to ${targetTier} plan`
                : `Upgraded to ${targetTier} plan. Please complete payment to activate.`
        });
    } catch (error: any) {
        console.error('Upgrade to tier error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Initialize Chapa payment for paid tiers (STANDARD or PRO)
 */
export const initializePaidTierPayment = async (req: Request, res: Response) => {
    try {
        const providerId = (req as any).user?.id;
        if (!providerId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

        let subscription = await ProviderSubscription.findOne({
            providerId,
            period: currentPeriod
        });

        if (!subscription) {
            return res.status(404).json({ message: 'No subscription found. Please upgrade first.' });
        }

        // Allow payment for all tiers after trial expires
        if (subscription.status === 'ACTIVE' && subscription.expiresAt && subscription.expiresAt > now) {
            return res.status(400).json({ message: 'Subscription already active and paid' });
        }

        // Determine payment amount:
        // - If subscription.amount > 0: Use it (admin may have set custom amount or previous payment amount)
        // - Otherwise: Use standard tier price from config
        let amount = subscription.amount;
        if (!amount || amount <= 0) {
            amount = getTierPrice(subscription.tier);
        }

        // For ENTERPRISE with no amount set, require admin to set custom amount first
        if (subscription.tier === 'ENTERPRISE' && amount === 0) {
            return res.status(400).json({
                message: 'ENTERPRISE plan requires custom pricing. Please contact support to set up your subscription amount.'
            });
        }

        // Validate amount > 0
        if (amount <= 0) {
            return res.status(400).json({
                message: 'Invalid subscription amount. Please contact support.'
            });
        }

        // Check for existing PENDING payment for this subscription
        let existingPayment = await SubscriptionPayment.findOne({
            subscriptionId: subscription._id,
            period: subscription.period,
            status: 'PENDING'
        }).sort({ createdAt: -1 }); // Get most recent

        // If existing payment is expired (>1 hour old), mark as FAILED
        if (existingPayment && existingPayment.expiresAt && existingPayment.expiresAt < now) {
            existingPayment.status = 'FAILED';
            existingPayment.failedAt = new Date();
            await existingPayment.save();
            existingPayment = null; // Treat as no existing payment
        }

        let subscriptionPayment: any;
        let chapaResponse: any;

        if (existingPayment) {
            // Return existing PENDING payment with NEW transaction reference
            subscriptionPayment = existingPayment;
            const user = (req as any).user;

            // Generate NEW txRef - Chapa doesn't allow reusing transaction references
            const newTxRef = generateTxRef();
            subscriptionPayment.chapaReference = newTxRef;
            subscriptionPayment.expiresAt = new Date(Date.now() + 60 * 60 * 1000);
            await subscriptionPayment.save();

            chapaResponse = await initializePayment({
                amount,
                email: user.email || `provider_${providerId}@queueflow.com`,
                firstName: user.firstName || 'Provider',
                lastName: user.fatherName || 'User',
                txRef: newTxRef,
                returnUrl: `${process.env.FRONTEND_URL || 'http://localhost:3000'}/subscription-payment-success?paymentId=${subscriptionPayment._id}`,
                customization: {
                    title: `${subscription.tier} Sub`,
                    description: sanitizeChapaDescription(`${subscription.tier} - ${subscription.period}`)
                }
            });

            if (chapaResponse.status !== 'success' || !chapaResponse.data?.checkout_url) {
                return res.status(500).json({ message: 'Failed to reinitialize payment with Chapa' });
            }
        } else {
            // Create new payment record
            const txRef = generateTxRef();
            const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // Payment link expires in 1 hour

            subscriptionPayment = await SubscriptionPayment.create({
                userId: providerId,
                subscriptionId: subscription._id,
                serviceId: subscription._id, // Using subscription ID as placeholder
                period: subscription.period,
                amount,
                chapaReference: txRef,
                status: 'PENDING',
                expiresAt
            });

            const user = (req as any).user;

            // Initialize Chapa payment
            chapaResponse = await initializePayment({
                amount,
                email: user.email || `provider_${providerId}@queueflow.com`,
                firstName: user.firstName || 'Provider',
                lastName: user.fatherName || 'User',
                txRef,
                returnUrl: `${process.env.FRONTEND_URL || 'http://localhost:3000'}/subscription-payment-success?paymentId=${subscriptionPayment._id}`,
                customization: {
                    title: `${subscription.tier} Sub`,
                    description: sanitizeChapaDescription(`${subscription.tier} - ${subscription.period}`)
                }
            });

            if (chapaResponse.status !== 'success' || !chapaResponse.data?.checkout_url) {
                subscriptionPayment.status = 'FAILED';
                subscriptionPayment.failedAt = new Date();
                await subscriptionPayment.save();
                return res.status(500).json({ message: 'Failed to initialize payment with Chapa' });
            }
        }

        res.json({
            paymentId: subscriptionPayment._id,
            subscriptionId: subscription._id,
            period: subscription.period,
            tier: subscription.tier,
            amount,
            chapaCheckoutUrl: chapaResponse.data.checkout_url,
            txRef: subscriptionPayment.chapaReference,
            message: `${subscription.tier} subscription payment for ${subscription.period}: ${amount} Br`
        });
    } catch (error: any) {
        console.error('Initialize paid tier payment error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Generic downgrade to any lower tier
 * Schedules downgrade for when current paid period ends
 */
export const downgradeSubscription = async (req: Request, res: Response) => {
    try {
        const providerId = (req as any).user?.id;
        if (!providerId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const { tier } = req.body;
        if (!tier || !['STARTER', 'PROFESSIONAL', 'ENTERPRISE'].includes(tier)) {
            return res.status(400).json({ message: 'Invalid tier. Must be STARTER, PROFESSIONAL, or ENTERPRISE' });
        }

        const targetTier = tier as SubscriptionTier;

        if (!TRANSITION_RULES.allowDowngrade) {
            return res.status(400).json({ message: 'Downgrades are not allowed' });
        }

        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

        const subscription = await ProviderSubscription.findOne({
            providerId,
            period: currentPeriod
        });

        if (!subscription) {
            return res.status(404).json({ message: 'No subscription found' });
        }

        const currentTier = subscription.tier;

        // Validate transition
        if (!isValidTierTransition(currentTier, targetTier)) {
            return res.status(400).json({ message: `Cannot transition from ${currentTier} to ${targetTier}` });
        }

        // Check if it's a downgrade
        if (!isDowngrade(currentTier, targetTier)) {
            return res.status(400).json({ message: `${targetTier} is not a downgrade from ${currentTier}. Use upgrade endpoint instead.` });
        }

        // Check if already on this tier
        if (currentTier === targetTier) {
            return res.status(400).json({ message: `Already on ${targetTier} plan` });
        }

        // If current tier is FREE or no expiry date, downgrade immediately (shouldn't normally happen)
        if (currentTier === 'STARTER' || !subscription.expiresAt) {
            const tierPrice = getTierPrice(targetTier);
            subscription.tier = targetTier;
            subscription.amount = tierPrice;
            subscription.status = 'ACTIVE';
            subscription.autoRenew = false;
            subscription.expiresAt = undefined;
            subscription.paidAt = tierPrice === 0 ? new Date() : undefined;
            subscription.scheduledDowngradeTo = undefined;
            await subscription.save();

            await invalidateProviderStatus(providerId);
            await invalidateSubscriptionCache(providerId);

            return res.json({
                subscription,
                message: `Downgraded to ${targetTier} plan immediately`,
                immediate: true
            });
        }

        // SCHEDULE DOWNGRADE FOR END OF CURRENT PAID PERIOD
        subscription.scheduledDowngradeTo = targetTier;
        subscription.autoRenew = false; // Prevent auto-renewal at current tier
        await subscription.save();

        // Invalidate subscription cache so UI shows scheduled downgrade immediately
        // Note: Provider status cache is NOT invalidated - user keeps current tier limits
        await invalidateSubscriptionCache(providerId);

        // Notify provider
        const expiryDate = subscription.expiresAt.toISOString().split('T')[0];
        sendToUser(providerId, 'subscription-downgrade-scheduled', {
            subscriptionId: subscription._id,
            fromTier: currentTier,
            toTier: targetTier,
            effectiveDate: expiryDate,
            period: currentPeriod
        });

        res.json({
            subscription,
            message: `Downgrade to ${targetTier} scheduled for ${expiryDate}. You will continue to use ${currentTier} features until then.`,
            scheduledDowngrade: {
                targetTier,
                effectiveDate: expiryDate,
                currentTier
            }
        });
    } catch (error: any) {
        console.error('Downgrade subscription error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Cancel scheduled downgrade
 */
export const cancelScheduledDowngrade = async (req: Request, res: Response) => {
    try {
        const providerId = (req as any).user?.id;
        if (!providerId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

        const subscription = await ProviderSubscription.findOne({
            providerId,
            period: currentPeriod
        });

        if (!subscription) {
            return res.status(404).json({ message: 'No subscription found' });
        }

        if (!subscription.scheduledDowngradeTo) {
            return res.status(400).json({ message: 'No scheduled downgrade to cancel' });
        }

        const previousTarget = subscription.scheduledDowngradeTo;
        subscription.scheduledDowngradeTo = undefined;
        subscription.autoRenew = true; // Re-enable auto-renewal
        await subscription.save();

        await invalidateSubscriptionCache(providerId);

        res.json({
            subscription,
            message: `Cancelled scheduled downgrade to ${previousTarget}. Your ${subscription.tier} subscription will continue.`
        });
    } catch (error: any) {
        console.error('Cancel downgrade error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Cancel pending upgrade and revert to FREE tier
 */
/**
 * REMOVED: cancelPendingUpgrade
 * Reason: Providers must pay for assigned tiers. No free access by canceling upgrades.
 * Admins can grant explicit free trials using grantTierTrial endpoint.
 */

/**
 * Admin: Change provider tier directly
 */
export const adminChangeTier = async (req: Request, res: Response) => {
    try {
        const { providerId, tier, months = 1, customAmount, extendTrialDays, manualPayment } = req.body;

        if (!providerId) {
            return res.status(400).json({ message: 'providerId is required' });
        }

        if (!tier || !['STARTER', 'PROFESSIONAL', 'ENTERPRISE'].includes(tier)) {
            return res.status(400).json({ message: 'Invalid tier. Must be STARTER, PROFESSIONAL, or ENTERPRISE' });
        }

        const targetTier = tier as SubscriptionTier;

        // For ENTERPRISE tier, customAmount (total contract value) is required
        if (targetTier === 'ENTERPRISE' && customAmount === undefined) {
            return res.status(400).json({ message: 'Total contract amount is required for ENTERPRISE tier' });
        }

        // Validate reasonable amount for ENTERPRISE
        if (targetTier === 'ENTERPRISE' && customAmount !== undefined && customAmount < 1000) {
            return res.status(400).json({ message: 'ENTERPRISE contract amount must be at least 1,000 ETB' });
        }

        const provider = await User.findById(providerId);
        if (!provider || provider.role !== 'PROVIDER') {
            return res.status(404).json({ message: 'Provider not found' });
        }

        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

        // Check if extending existing trial
        const existingSubscription = await ProviderSubscription.findOne({
            providerId,
            period: currentPeriod
        });

        // PROTECT ACTIVE PAID SUBSCRIPTIONS FROM PRICE CHANGES
        // If subscription is ACTIVE and paid, only allow price changes within 1 day of expiration
        if (existingSubscription &&
            existingSubscription.status === 'ACTIVE' &&
            existingSubscription.paidAt &&
            existingSubscription.expiresAt &&
            !manualPayment) { // Allow override if manual payment

            const daysUntilExpiry = Math.ceil(
                (existingSubscription.expiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
            );

            // Check if this is a price change (not tier change or trial extension)
            const isPriceChange = customAmount !== undefined &&
                                 customAmount !== existingSubscription.amount &&
                                 existingSubscription.tier === targetTier;

            // Prevent price changes if more than 1 day remains
            if (isPriceChange && daysUntilExpiry > 1) {
                const expiryDate = existingSubscription.expiresAt.toISOString().split('T')[0];
                const message = t(req, 'subscription.cannotChangePriceActive', {
                    amount: existingSubscription.amount.toLocaleString(),
                    expiryDate,
                    daysRemaining: daysUntilExpiry
                });

                return res.status(400).json({
                    message,
                    currentAmount: existingSubscription.amount,
                    requestedAmount: customAmount,
                    expiresAt: expiryDate,
                    daysRemaining: daysUntilExpiry,
                    canChangePriceOn: new Date(existingSubscription.expiresAt.getTime() - 24 * 60 * 60 * 1000).toISOString().split('T')[0]
                });
            }

            // PROTECT ACTIVE PAID SUBSCRIPTIONS FROM IMMEDIATE DOWNGRADES
            // Schedule downgrades for end of current period (respect what they paid for)
            const isDowngradeAttempt = isDowngrade(existingSubscription.tier, targetTier);

            if (isDowngradeAttempt && daysUntilExpiry > 0 && !manualPayment) {
                const expiryDate = existingSubscription.expiresAt.toISOString().split('T')[0];

                // Schedule the downgrade instead of doing it immediately
                existingSubscription.scheduledDowngradeTo = targetTier;
                existingSubscription.autoRenew = false; // Prevent auto-renewal at current tier
                await existingSubscription.save();

                await invalidateSubscriptionCache(providerId);

                sendToUser(providerId, 'subscription-downgrade-scheduled', {
                    subscriptionId: existingSubscription._id,
                    fromTier: existingSubscription.tier,
                    toTier: targetTier,
                    effectiveDate: expiryDate,
                    period: currentPeriod
                });

                const downgradeMsgTranslated = t(req, 'subscription.scheduledDowngrade', {
                    tier: targetTier,
                    date: expiryDate,
                    currentTier: existingSubscription.tier,
                    daysRemaining: daysUntilExpiry
                });

                return res.status(200).json({
                    subscription: existingSubscription,
                    message: downgradeMsgTranslated,
                    scheduledDowngrade: {
                        targetTier,
                        effectiveDate: expiryDate,
                        currentTier: existingSubscription.tier,
                        daysRemaining: daysUntilExpiry
                    }
                });
            }
        }

        const isExtendingTrial = extendTrialDays && extendTrialDays > 0 &&
                                existingSubscription &&
                                existingSubscription.tier === 'STARTER' &&
                                existingSubscription.amount === 0;

        // Calculate expiration date
        let expiresAt: Date;
        if (isExtendingTrial && existingSubscription?.expiresAt) {
            // Extend from current expiration date
            const currentExpiry = new Date(existingSubscription.expiresAt);
            expiresAt = new Date(currentExpiry);
            expiresAt.setDate(expiresAt.getDate() + extendTrialDays);
        } else {
            // New subscription - add exact number of days (30 days per month)
            expiresAt = new Date(now);
            const daysToAdd = months * 30;  // 30 days per month (not calendar months)
            expiresAt.setDate(expiresAt.getDate() + daysToAdd);
        }

        // Business Model:
        // - STARTER: Free trial ONLY for first-time providers. Otherwise 1,500 ETB/month
        // - PROFESSIONAL/ENTERPRISE: Always require payment (no free trial)
        // - MANUAL PAYMENT: Admin can mark as paid (for bank transfers, cash, etc.)
        let amount: number;
        let needsPayment: boolean;

        // Check if this is a first-time subscription (no previous paid subscriptions)
        const hasHadPaidSubscription = existingSubscription?.paidAt !== undefined;

        if (targetTier === 'STARTER' && !hasHadPaidSubscription && !isExtendingTrial && !manualPayment) {
            // First-time STARTER assignment - free trial
            amount = 0;
            needsPayment = false;
        } else if (targetTier === 'STARTER' && isExtendingTrial) {
            // Extending existing trial - keep free
            amount = 0;
            needsPayment = false;
        } else if (targetTier === 'STARTER' && hasHadPaidSubscription && !manualPayment) {
            amount = getTierPrice('STARTER');
            needsPayment = true;
        } else {
            amount = targetTier === 'ENTERPRISE' && customAmount !== undefined
                ? customAmount
                : getTierPrice(targetTier);
            needsPayment = !manualPayment;
        }

        let finalExpiresAt: Date | undefined;
        let finalStatus: 'ACTIVE' | 'PENDING';
        let finalPaidAt: Date | undefined;

        if (isExtendingTrial) {
            finalExpiresAt = expiresAt;
            finalStatus = 'ACTIVE';
            finalPaidAt = existingSubscription?.paidAt || now;
        } else if (manualPayment) {
            finalExpiresAt = expiresAt;
            finalStatus = 'ACTIVE';
            finalPaidAt = now;
        } else if (needsPayment) {
            finalExpiresAt = undefined;
            finalStatus = 'PENDING';
            finalPaidAt = undefined;
        } else {
            finalExpiresAt = expiresAt;
            finalStatus = 'ACTIVE';
            finalPaidAt = now;
        }

        const subscription = await ProviderSubscription.findOneAndUpdate(
            { providerId, period: currentPeriod },
            {
                tier: targetTier,
                amount,
                ...(finalStatus === 'ACTIVE' && { paidAmount: amount }),
                status: finalStatus,
                paidAt: finalPaidAt,
                expiresAt: finalExpiresAt,
                autoRenew: false
            },
            { new: true, upsert: true }
        );

        await invalidateProviderStatus(providerId);
        await invalidateSubscriptionCache(providerId);

        const eventData = {
            tier: targetTier,
            amount,
            status: finalStatus,
            message: t(req, 'subscription.subscriptionUpdated')
        };
        console.log('Sending subscription-updated event to provider:', String(providerId), eventData);
        sendToUser(String(providerId), 'subscription-updated', eventData);

        // Calculate effective monthly rate for ENTERPRISE
        const effectiveMonthlyRate = targetTier === 'ENTERPRISE' && months > 0
            ? Math.round(amount / months)
            : amount;

        let message = '';
        if (isExtendingTrial) {
            // Extending existing STARTER trial
            const totalDays = Math.ceil((expiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
            const expiryDate = expiresAt.toISOString().split('T')[0];
            message = t(req, 'subscription.extendedTrial', {
                days: extendTrialDays,
                expiryDate,
                totalDays
            });
            if (provider.phone) {
                await sendSMS(provider.phone, `✨ Your STARTER trial has been extended by ${extendTrialDays} days! You now have ${totalDays} days remaining. Login at teraye.com`);
            }
        } else if (manualPayment) {
            // MANUAL PAYMENT - Admin confirmed offline payment (bank transfer, cash, etc.)
            const activeDays = Math.ceil((expiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
            const expiryDate = expiresAt.toISOString().split('T')[0];
            message = t(req, 'subscription.manualPaymentActivated', {
                tier: targetTier,
                amount: amount.toLocaleString(),
                months,
                expiryDate,
                activeDays
            });
            if (provider.phone) {
                await sendSMS(provider.phone, `🎉 ${targetTier} plan ACTIVATED! Your payment of ${amount.toLocaleString()} ETB has been confirmed. Valid for ${activeDays} days. Login at teraye.com`);
            }
        } else if (needsPayment) {
            // PROFESSIONAL/ENTERPRISE - payment required via Chapa
            message = `Set ${targetTier} plan: ${amount.toLocaleString()} ETB for ${months} month(s). Provider must complete payment to activate.`;
            if (provider.phone) {
                const planName = targetTier === 'ENTERPRISE' ? 'ENTERPRISE' : `${targetTier} (${amount.toLocaleString()} ETB/mo)`;
                await sendSMS(provider.phone, `🎉 ${planName} plan assigned! Pay ${amount.toLocaleString()} ETB to activate. Login at teraye.com`);
            }
        } else {
            // STARTER - free trial granted
            const trialDays = Math.ceil((expiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
            const expiryDate = expiresAt.toISOString().split('T')[0];
            message = t(req, 'subscription.trialGranted', {
                days: trialDays,
                expiryDate
            });
            if (provider.phone) {
                await sendSMS(provider.phone, `🎉 STARTER plan activated with ${trialDays}-day FREE trial! Login at teraye.com to start using your services.`);
            }
        }

        res.status(200).json({
            subscription,
            message,
            effectiveMonthlyRate: targetTier === 'ENTERPRISE' && (needsPayment || manualPayment) ? effectiveMonthlyRate : undefined,
            requiresPayment: needsPayment,
            isTrial: !needsPayment && !manualPayment,
            manualPaymentConfirmed: manualPayment || false
        });
    } catch (error: any) {
        console.error('Admin change tier error:', error);
        res.status(500).json({ message: error.message });
    }
};
