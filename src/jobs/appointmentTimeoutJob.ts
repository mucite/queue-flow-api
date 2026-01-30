import cron from 'node-cron';
import { processAppointmentTimeouts } from '../services/appointmentTimeout.service.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

/**
 * Appointment Timeout Background Job
 *
 * Runs every 15 minutes to:
 * - Send soft reminders (30 min past)
 * - Auto-refund hard timeouts (3 hours past)
 * - Cleanup old appointments (next day)
 */
export const startAppointmentTimeoutJob = () => {
    // Run every 15 minutes: */15 * * * *
    // Timezone: Africa/Addis_Ababa (Ethiopian Time)
    cron.schedule('*/15 * * * *', async () => {
        const timestamp = formatEthiopianLog();
        console.log(`[Appointment Timeout Job] Started at ${timestamp}`);

        try {
            const stats = await processAppointmentTimeouts();
            console.log(`[Appointment Timeout Job] Completed at ${timestamp}:`, {
                missedCount: stats.missedCount,
                hardTimeouts: stats.hardTimeouts
            });
        } catch (error) {
            console.error('[Appointment Timeout Job] Error:', error);
        }
    });

    console.log('[Cron Job] Appointment Timeout Job Scheduled (Every 15 minutes)');
};

/**
 * Manual trigger for testing or admin dashboard
 */
export const triggerAppointmentTimeoutCheck = async () => {
    console.log('[Manual Trigger] Running appointment timeout check...');
    return await processAppointmentTimeouts();
};
