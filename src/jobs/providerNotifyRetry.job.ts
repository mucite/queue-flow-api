import cron from 'node-cron';
import Service from '../models/Service.js';
import {
    notifyProviderDecision,
    MAX_NOTIFY_ATTEMPTS,
    NOTIFY_WINDOW_DAYS
} from '../services/providerNotification.service.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

/**
 * Provider decision notification retry job
 *
 * Approve and decline both notify inline, after the HTTP response. That send can
 * fail for reasons outside the request: SMS_ENABLED off at the time, the SMS
 * gateway down, Telegram refusing, or the process restarting mid-flight. Each
 * decision is stamped on the Service, so this sweep finds the ones that were
 * decided but never delivered and tries again.
 *
 * Runs every 15 minutes. A decision is abandoned after MAX_NOTIFY_ATTEMPTS
 * tries or NOTIFY_WINDOW_DAYS, whichever comes first.
 */
export const startProviderNotifyRetryJob = () => {
    cron.schedule('*/15 * * * *', async () => {
        try {
            const cutoff = new Date(Date.now() - NOTIFY_WINDOW_DAYS * 24 * 60 * 60 * 1000);

            const pending = await Service.find({
                'decisionNotify.decidedAt': { $gte: cutoff },
                'decisionNotify.notifiedAt': null,
                'decisionNotify.attempts': { $lt: MAX_NOTIFY_ATTEMPTS },
                providerUserId: { $ne: null }
            })
                .select('_id providerUserId decisionNotify')
                .sort({ 'decisionNotify.decidedAt': 1 })
                .limit(50)
                .lean();

            if (pending.length === 0) return;

            console.log(`[Provider Notify Retry] Running at ${formatEthiopianLog(new Date())} — ${pending.length} undelivered`);

            let delivered = 0;
            for (const service of pending as any[]) {
                const result = await notifyProviderDecision({
                    serviceId: service._id,
                    providerUserId: service.providerUserId,
                    kind: service.decisionNotify.kind,
                    reason: service.decisionNotify.reason
                });
                if (result.delivered) {
                    delivered++;
                    console.log(`[Provider Notify Retry] Delivered ${service.decisionNotify.kind} for service ${service._id} via ${result.channel}`);
                }
            }

            console.log(`[Provider Notify Retry] Completed. Delivered: ${delivered}/${pending.length}`);
        } catch (error: any) {
            console.error('[Provider Notify Retry] Error:', error.message);
        }
    }, {
        timezone: 'Africa/Addis_Ababa'
    });

    console.log('✓ Provider decision notification retry job started (runs every 15 minutes)');
};
