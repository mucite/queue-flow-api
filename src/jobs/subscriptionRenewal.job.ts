import cron from 'node-cron';
import { expireOverdueSubscriptions } from '../services/subscription.service.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

export const startSubscriptionRenewalJob = () => {
    cron.schedule('0 * * * *', async () => {
        try {
            const expired = await expireOverdueSubscriptions();
            if (expired > 0) {
                console.log(`[Subscription Renewal] Expired ${expired} subscriptions at ${formatEthiopianLog()}`);
            }
        } catch (err) {
            console.error('[Subscription Renewal] Error:', err);
        }
    });
    console.log('[Cron Job] Subscription Renewal Job Scheduled (every hour)');
};
