import cron from 'node-cron';
import ProviderSubscription from '../models/ProviderSubscription.js';
import { sendToUser } from '../utils/eventBus.js';
import { invalidateProviderStatus } from '../utils/providerStatusCache.js';
import { invalidateSubscriptionCache } from '../utils/subscriptionLimits.js';
import { TRANSITION_RULES } from '../config/subscription.config.js';
import { processBatch } from '../utils/batchProcessor.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

/**
 * Subscription Expiry Job
 * Runs daily at 00:05 Ethiopian Time to handle expired subscriptions
 *
 * Features:
 * - Finds ACTIVE subscriptions that have expired
 * - Applies 3-day grace period before downgrading to FREE
 * - Sends warning events during grace period
 * - Downgrades to FREE after grace period ends
 * - Invalidates provider status cache
 */

const GRACE_PERIOD_MS = TRANSITION_RULES.gracePeriodDays * 24 * 60 * 60 * 1000;

export const checkExpiredSubscriptions = async () => {
    try {
        const now = new Date();
        const timestamp = formatEthiopianLog(now);
        console.log(`[Subscription Expiry Job] Running at ${timestamp}`);

        let gracePeriodCount = 0;
        let downgradedCount = 0;

        // Pre-fetch all provider data to avoid N+1 query in loop
        const expiredSubscriptions = await ProviderSubscription.find({
            tier: { $in: ['STANDARD', 'PRO'] },
            status: 'ACTIVE',
            expiresAt: { $lt: now }
        }).select('providerId tier period expiresAt scheduledDowngradeTo amount status autoRenew').lean();

        const providerIds = expiredSubscriptions.map(s => s.providerId);
        const User = (await import('../models/User.js')).default;
        const providers = await User.find({ _id: { $in: providerIds } })
            .select('firstName fatherName email businessName')
            .lean();

        const providerMap = new Map(providers.map(p => [String(p._id), p]));

        const result = await processBatch(
            ProviderSubscription,
            {
                tier: { $in: ['STANDARD', 'PRO'] },
                status: 'ACTIVE',
                expiresAt: { $lt: now }
            },
            async (subscription) => {
                const providerId = String(subscription.providerId);
                const expiryDate = subscription.expiresAt!;
                const timeSinceExpiry = now.getTime() - expiryDate.getTime();
                const daysExpired = Math.floor(timeSinceExpiry / (24 * 60 * 60 * 1000));

                // Check if still within grace period
                if (timeSinceExpiry <= GRACE_PERIOD_MS) {
                    // Still in grace period - send warning
                    const daysRemaining = TRANSITION_RULES.gracePeriodDays - daysExpired;

                    sendToUser(providerId, 'subscription-grace-period', {
                        subscriptionId: subscription._id,
                        tier: subscription.tier,
                        period: subscription.period,
                        expiresAt: expiryDate,
                        daysRemaining,
                        gracePeriodDays: TRANSITION_RULES.gracePeriodDays
                    });

                    gracePeriodCount++;
                } else {
                    // Grace period ended - apply scheduled downgrade or downgrade to FREE
                    const oldTier = subscription.tier;
                    const targetTier = subscription.scheduledDowngradeTo || 'STARTER';

                    subscription.tier = targetTier;
                    subscription.amount = 0; // Scheduled downgrades don't require immediate payment
                    subscription.status = 'EXPIRED';
                    subscription.autoRenew = false;
                    subscription.scheduledDowngradeTo = undefined; // Clear scheduled downgrade
                    await subscription.save();

                    // Invalidate caches
                    await Promise.all([
                        invalidateProviderStatus(providerId),
                        invalidateSubscriptionCache(providerId)
                    ]);

                    // Notify provider
                    sendToUser(providerId, 'subscription-expired', {
                        subscriptionId: subscription._id,
                        fromTier: oldTier,
                        toTier: targetTier,
                        period: subscription.period,
                        expiredAt: expiryDate,
                        downgradedAt: now,
                        wasScheduled: !!subscription.scheduledDowngradeTo
                    });

                    downgradedCount++;
                }
            },
            {
                batchSize: 500,
                concurrency: 10,
                onBatchStart: (batchNum, size) => {
                    console.log(`[Subscription Expiry Job] Processing batch ${batchNum} (${size} subscriptions)`);
                },
                onBatchComplete: (batchNum, processed, errors) => {
                    console.log(`[Subscription Expiry Job] Batch ${batchNum} complete - Processed: ${processed}, Errors: ${errors}`);
                },
                onItemError: (subscription, error) => {
                    console.error(`[Subscription Expiry Job] Error processing ${subscription._id}:`, error);
                }
            }
        );

        console.log(`[Subscription Expiry Job] Completed - Total: ${result.total}, Grace: ${gracePeriodCount}, Downgraded: ${downgradedCount}, Errors: ${result.failed}`);

        return {
            total: result.total,
            gracePeriod: gracePeriodCount,
            downgraded: downgradedCount,
            failed: result.failed
        };
    } catch (error) {
        console.error('[Subscription Expiry Job] Error:', error);
        throw error;
    }
};

/**
 * Start the subscription expiry cron job
 * Schedule: Every day at 00:05 EAT (Ethiopian Time)
 */
export const startSubscriptionExpiryJob = () => {
    // Run daily at 00:05 Ethiopian Time
    cron.schedule('5 0 * * *', async () => {
        try {
            await checkExpiredSubscriptions();
        } catch (error) {
            console.error('[Subscription Expiry Job] Cron execution error:', error);
        }
    }, {
        timezone: 'Africa/Addis_Ababa'
    });

    console.log('[Subscription Expiry Job] Scheduled to run daily at 00:05 Ethiopian Time');
};