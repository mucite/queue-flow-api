import { Request, Response } from 'express';
import ProviderSubscription from '../models/ProviderSubscription.js';
import SubscriptionPayment from '../models/SubscriptionPayment.js';
import User from '../models/User.js';
import { sendToUser } from '../utils/eventBus.js';
import { invalidateProviderStatus } from '../utils/providerStatusCache.js';
import { initializePayment, verifyPayment, generateTxRef, sanitizeChapaDescription } from '../services/chapa.service.js';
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
        // Transform config into a cleaner format for frontend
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

        const subscription = await getProviderSubscription(providerId);
        const usageStats = await getProviderUsageStats(providerId);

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
                        const nextMonth = new Date();
                        nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
                        nextMonth.setUTCDate(1);
                        nextMonth.setUTCHours(0, 0, 0, 0);

                        subscription.status = 'ACTIVE';
                        subscription.paymentId = payment._id;
                        subscription.txId = payment.chapaReference;
                        subscription.paidAt = new Date();
                        subscription.expiresAt = nextMonth; // Expires at start of next month
                        await subscription.save();

                        // Invalidate caches after subscription payment
                        await invalidateProviderStatus(providerId);
                        await invalidateSubscriptionCache(providerId);

                        // Notify provider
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
                    // Payment verification returned but payment failed/cancelled
                    payment.status = 'FAILED';
                    payment.chapaResponse = verification;
                    payment.failedAt = new Date();
                    await payment.save();

                    // Update subscription status to EXPIRED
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
                // Network/API error - keep PENDING so user can retry
            }
        }

        // Return current status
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

        // Filter out subscriptions with deleted providers (providerId is null)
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

        // Find all STANDARD/PRO subscriptions from last month that have autoRenew enabled
        const lastMonth = new Date(now);
        lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1);
        const lastPeriod = `${lastMonth.getUTCFullYear()}-${String(lastMonth.getUTCMonth() + 1).padStart(2, '0')}`;

        const lastMonthPaidSubs = await ProviderSubscription.find({
            period: lastPeriod,
            tier: { $in: ['STANDARD', 'PRO'] },
            status: 'ACTIVE',
            autoRenew: true
        });

        const created: any[] = [];

        for (const oldSub of lastMonthPaidSubs) {
            // Check if current month subscription already exists
            const existing = await ProviderSubscription.findOne({
                providerId: oldSub.providerId,
                period: currentPeriod
            });

            if (existing) continue;

            const tierPrice = getTierPrice(oldSub.tier);

            // Create new subscription for current month (PENDING payment)
            const newSub = await ProviderSubscription.create({
                providerId: oldSub.providerId,
                period: currentPeriod,
                tier: oldSub.tier,
                amount: tierPrice,
                status: 'PENDING',
                autoRenew: true
            });

            created.push(newSub);

            // Notify provider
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
        const { providerId, tier = 'PRO', months = 1 } = req.body;

        if (!providerId) {
            return res.status(400).json({ message: 'providerId is required' });
        }

        if (!tier || !['STANDARD', 'PRO'].includes(tier)) {
            return res.status(400).json({ message: 'tier must be STANDARD or PRO' });
        }

        const targetTier = tier as SubscriptionTier;

        const provider = await User.findById(providerId);
        if (!provider || provider.role !== 'PROVIDER') {
            return res.status(404).json({ message: 'Provider not found' });
        }

        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

        // Update or create subscription
        const expiresAt = new Date(now);
        expiresAt.setUTCMonth(expiresAt.getUTCMonth() + months);

        const subscription = await ProviderSubscription.findOneAndUpdate(
            { providerId, period: currentPeriod },
            {
                tier: targetTier,
                amount: 0,
                status: 'ACTIVE',
                paidAt: now,
                expiresAt,
                autoRenew: false // Don't auto-renew trials
            },
            { new: true, upsert: true }
        );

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
                tier: 'FREE',
                amount: 0,
                status: 'ACTIVE'
            });
        }

        // Check if already STANDARD or higher
        if (subscription.tier === 'STANDARD' || subscription.tier === 'PRO') {
            return res.status(400).json({ message: `Already on ${subscription.tier} tier` });
        }

        // Create STANDARD subscription with PENDING payment
        const standardSubscription = await ProviderSubscription.findOneAndUpdate(
            { providerId, period: currentPeriod },
            {
                tier: 'STANDARD',
                amount: getTierPrice('STANDARD'),
                status: 'PENDING',
                autoRenew: true
            },
            { new: true, upsert: true }
        );

        res.json({
            subscription: standardSubscription,
            message: 'Upgraded to STANDARD tier. Please complete payment to activate.'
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
        if (!tier || !['FREE', 'STANDARD', 'PRO'].includes(tier)) {
            return res.status(400).json({ message: 'Invalid tier. Must be FREE, STANDARD, or PRO' });
        }

        const targetTier = tier as SubscriptionTier;
        const now = new Date();

        // Get current subscription
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        let currentSubscription = await ProviderSubscription.findOne({
            providerId,
            period: currentPeriod
        });

        // Create subscription if doesn't exist
        if (!currentSubscription) {
            currentSubscription = await ProviderSubscription.create({
                providerId,
                period: currentPeriod,
                tier: 'FREE',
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
            return res.status(400).json({ message: `Already on ${targetTier} tier` });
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
                ? `Upgraded to ${targetTier} tier`
                : `Upgraded to ${targetTier} tier. Please complete payment to activate.`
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

        if (subscription.tier === 'FREE') {
            return res.status(400).json({ message: 'FREE tier does not require payment' });
        }

        if (subscription.status === 'ACTIVE' && subscription.expiresAt && subscription.expiresAt > now) {
            return res.status(400).json({ message: 'Subscription already active and paid' });
        }

        const amount = getTierPrice(subscription.tier);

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
        if (!tier || !['FREE', 'STANDARD', 'PRO'].includes(tier)) {
            return res.status(400).json({ message: 'Invalid tier. Must be FREE, STANDARD, or PRO' });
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
            return res.status(400).json({ message: `Already on ${targetTier} tier` });
        }

        // If current tier is FREE or no expiry date, downgrade immediately (shouldn't normally happen)
        if (currentTier === 'FREE' || !subscription.expiresAt) {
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
                message: `Downgraded to ${targetTier} tier immediately`,
                immediate: true
            });
        }

        // SCHEDULE DOWNGRADE FOR END OF CURRENT PAID PERIOD
        subscription.scheduledDowngradeTo = targetTier;
        subscription.autoRenew = false; // Prevent auto-renewal at current tier
        await subscription.save();

        // Don't invalidate caches - user continues using current tier until expiry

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
 * Cancel pending upgrade and revert to FREE tier
 */
export const cancelPendingUpgrade = async (req: Request, res: Response) => {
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

        // Only allow cancelling PENDING subscriptions
        if (subscription.status !== 'PENDING') {
            return res.status(400).json({ message: 'No pending upgrade to cancel' });
        }

        // Revert to FREE tier
        subscription.tier = 'FREE';
        subscription.status = 'ACTIVE';
        subscription.amount = 0;
        subscription.paidAt = new Date();
        subscription.expiresAt = undefined;
        subscription.autoRenew = false;
        await subscription.save();

        // Cancel any pending payments
        await SubscriptionPayment.updateMany(
            { userId: providerId, status: 'PENDING' },
            { status: 'CANCELLED', failedAt: new Date() }
        );

        await invalidateProviderStatus(providerId);
        await invalidateSubscriptionCache(providerId);

        res.json({
            subscription,
            message: 'Upgrade cancelled. Reverted to FREE tier.'
        });
    } catch (error: any) {
        console.error('Cancel pending upgrade error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Admin: Change provider tier directly
 */
export const adminChangeTier = async (req: Request, res: Response) => {
    try {
        const { providerId, tier, months = 1 } = req.body;

        if (!providerId) {
            return res.status(400).json({ message: 'providerId is required' });
        }

        if (!tier || !['FREE', 'STANDARD', 'PRO'].includes(tier)) {
            return res.status(400).json({ message: 'Invalid tier. Must be FREE, STANDARD, or PRO' });
        }

        const targetTier = tier as SubscriptionTier;

        const provider = await User.findById(providerId);
        if (!provider || provider.role !== 'PROVIDER') {
            return res.status(404).json({ message: 'Provider not found' });
        }

        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

        const expiresAt = targetTier !== 'FREE' ? (() => {
            const expiry = new Date(now);
            expiry.setUTCMonth(expiry.getUTCMonth() + months);
            return expiry;
        })() : undefined;

        const tierPrice = getTierPrice(targetTier);

        // Update or create subscription
        const subscription = await ProviderSubscription.findOneAndUpdate(
            { providerId, period: currentPeriod },
            {
                tier: targetTier,
                amount: tierPrice,
                status: 'ACTIVE',
                paidAt: now,
                expiresAt,
                autoRenew: false // Admin-granted tiers don't auto-renew
            },
            { new: true, upsert: true }
        );

        // Invalidate cache
        invalidateProviderStatus(providerId);

        res.status(200).json({
            subscription,
            message: `Changed provider ${providerId} to ${targetTier} tier${targetTier !== 'FREE' ? ` for ${months} month(s)` : ''}`
        });
    } catch (error: any) {
        console.error('Admin change tier error:', error);
        res.status(500).json({ message: error.message });
    }
};
