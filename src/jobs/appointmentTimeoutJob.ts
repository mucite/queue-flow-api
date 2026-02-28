import cron from 'node-cron';
import { processAppointmentTimeouts, processProviderNoShows } from '../services/appointmentTimeout.service.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

/**
 * Appointment Timeout Background Job
 *
 * Runs every 15 minutes to:
 * - Provider no-show check (T+30 min): auto-cancel, full customer refund, 20 ETB provider penalty
 * - Customer no-show timeout (T+3 hours): mark MISSED, add 25 ETB customer debt
 *
 * Order matters: provider no-show runs first so it can cancel appointments before
 * the customer no-show job would incorrectly charge customers for provider failures.
 */
export const startAppointmentTimeoutJob = () => {
    // Run every 15 minutes: */15 * * * *
    // Timezone: Africa/Addis_Ababa (Ethiopian Time)
    cron.schedule('*/15 * * * *', async () => {
        const timestamp = formatEthiopianLog();
        try {
            // Run provider no-show check FIRST — cancels appointments so customer timeout
            // job never sees them and won't charge customers for provider failures
            const providerStats = await processProviderNoShows();
            if (providerStats.processedCount > 0) {
                console.log(`[Appointment Timeout Job] Provider no-shows: ${providerStats.processedCount}`);
            }

            const stats = await processAppointmentTimeouts();
            console.log(`[Appointment Timeout Job] Completed at ${timestamp}:`, {
                providerNoShows: providerStats.processedCount,
                customerMissed: stats.missedCount
            });
        } catch (error) {
            console.error('[Appointment Timeout Job] Error:', error);
        }
    });

    console.log('[Cron Job] Appointment Timeout Job Scheduled (Every 15 minutes) — provider no-show (T+30m) + customer no-show (T+3h)');
};

/**
 * Manual trigger for testing or admin dashboard
 */
export const triggerAppointmentTimeoutCheck = async () => {
    const [providerStats, timeoutStats] = await Promise.all([
        processProviderNoShows(),
        processAppointmentTimeouts()
    ]);
    return { providerNoShows: providerStats.processedCount, ...timeoutStats };
};
