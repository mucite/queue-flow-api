import cron from 'node-cron';
import { processAppointmentTimeouts } from '../services/appointmentTimeout.service';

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
    cron.schedule('*/15 * * * *', async () => {
        const timestamp = new Date().toISOString();
        console.log(`[Cron Job] Appointment Timeout Check Started: ${timestamp}`);

        try {
            const stats = await processAppointmentTimeouts();
            console.log(`[Cron Job] Completed:`, {
                timestamp,
                softReminders: stats.softReminders,
                hardTimeouts: stats.hardTimeouts,
                oldCleanups: stats.oldCleanups,
                totalRefunded: `${stats.totalRefunded} Birr`
            });
        } catch (error) {
            console.error('[Cron Job] Error processing appointment timeouts:', error);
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
