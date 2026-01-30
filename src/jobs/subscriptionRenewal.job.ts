import cron from 'node-cron';
import ProviderSubscription from '../models/ProviderSubscription.js';
import { sendToUser } from '../utils/eventBus.js';
import { getTierPrice } from '../config/subscription.config.js';
import { getCurrentPeriod, getLastPeriod } from '../utils/dateHelpers.js';
import { invalidateSubscriptionCache } from '../utils/subscriptionLimits.js';
import { processBatch } from '../utils/batchProcessor.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

/**
 * Subscription Renewal Job
 * Runs on 1st of every month at 00:00 Ethiopian Time to auto-generate renewal invoices
 *
 * Features:
 * - Finds all STANDARD/PRO subscriptions from last month with autoRenew=true
 * - Creates new PENDING subscription for the current month
 * - Amount based on tier (no prorating)
 * - Prevents duplicate invoices
 * - Sends renewal notification events
 */

export const generateRenewalInvoices = async () => {
    try {
        const now = new Date();
        const currentPeriod = getCurrentPeriod();
        const lastPeriod = getLastPeriod();
        const timestamp = formatEthiopianLog(now);

        console.log(`[Subscription Renewal Job] Running for period ${currentPeriod} at ${timestamp}`);

        const created: any[] = [];
        const skipped: any[] = [];

        // Pre-fetch existing subscriptions to avoid N+1 queries
        const existingProviders = new Set(
            (await ProviderSubscription.find({ period: currentPeriod })
                .select('providerId')
                .lean())
                .map(sub => String(sub.providerId))
        );

        const result = await processBatch(
            ProviderSubscription,
            {
                period: lastPeriod,
                tier: { $in: ['STANDARD', 'PRO'] },
                status: 'ACTIVE',
                autoRenew: true
            },
            async (oldSub) => {
                await oldSub.populate('providerId', 'firstName fatherName email businessName');
                const providerId = String(oldSub.providerId._id);

                if (existingProviders.has(providerId)) {
                    skipped.push({
                        providerId,
                        tier: oldSub.tier,
                        reason: 'already_exists'
                    });
                    return;
                }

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

                created.push({
                    subscriptionId: newSub._id,
                    providerId,
                    tier: oldSub.tier,
                    amount: tierPrice
                });

                // Invalidate subscription cache
                await invalidateSubscriptionCache(providerId);

                // Notify provider
                sendToUser(providerId, 'subscription-renewal-invoice', {
                    subscriptionId: newSub._id,
                    tier: oldSub.tier,
                    period: currentPeriod,
                    amount: tierPrice,
                    message: `Your ${oldSub.tier} subscription renewal invoice for ${currentPeriod} is ready. Please complete payment to continue.`
                });
            },
            {
                batchSize: 500,
                concurrency: 10,
                onBatchStart: (batchNum, size) => {
                    console.log(`[Subscription Renewal Job] Processing batch ${batchNum} (${size} subscriptions)`);
                },
                onBatchComplete: (batchNum, processed, errors) => {
                    console.log(`[Subscription Renewal Job] Batch ${batchNum} complete - Processed: ${processed}, Errors: ${errors}`);
                },
                onItemError: (subscription, error) => {
                    console.error(`[Subscription Renewal Job] Error processing ${subscription._id}:`, error);
                }
            }
        );

        console.log(`[Subscription Renewal Job] Completed - Created: ${created.length}, Skipped: ${skipped.length}, Errors: ${result.failed}`);

        return {
            period: currentPeriod,
            total: result.total,
            created: created.length,
            skipped: skipped.length,
            failed: result.failed,
            details: {
                created,
                skipped
            }
        };
    } catch (error) {
        console.error('[Subscription Renewal Job] Error:', error);
        throw error;
    }
};

/**
 * Start the subscription renewal cron job
 * Schedule: 1st of every month at 00:00 Ethiopian Time
 */
export const startSubscriptionRenewalJob = () => {
    // Run on 1st of every month at 00:00 Ethiopian Time
    cron.schedule('0 0 1 * *', async () => {
        try {
            await generateRenewalInvoices();
        } catch (error) {
            console.error('[Subscription Renewal Job] Cron execution error:', error);
        }
    }, {
        timezone: 'Africa/Addis_Ababa'
    });

    console.log('[Subscription Renewal Job] Scheduled to run on 1st of every month at 00:00 Ethiopian Time');
};