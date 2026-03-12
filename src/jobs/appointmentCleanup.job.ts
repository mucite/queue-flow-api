import cron from 'node-cron';
import Appointment from '../models/Appointment.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

/**
 * Appointment Cleanup Job
 * Runs daily at 02:00 (8:00 PM Ethiopian night time) to clean up old appointments
 *
 * Features:
 * - Deletes CANCELLED appointments older than 30 days
 * - Deletes COMPLETED appointments older than 90 days
 * - Deletes MISSED appointments older than 90 days
 * - Keeps recent appointments for audit and dispute handling
 * - Prevents database bloat from accumulating old records
 */

const CANCELLED_RETENTION_DAYS = 30; // Keep cancelled appointments for 30 days
const COMPLETED_RETENTION_DAYS = 90; // Keep completed/missed for 90 days (dispute period)

export const cleanupOldAppointments = async () => {
    try {
        const now = new Date();
        const timestamp = formatEthiopianLog(now);
        console.log(`[Appointment Cleanup Job] Running at ${timestamp}`);

        // Calculate cutoff dates
        const cancelledCutoff = new Date(now.getTime() - (CANCELLED_RETENTION_DAYS * 24 * 60 * 60 * 1000));
        const completedCutoff = new Date(now.getTime() - (COMPLETED_RETENTION_DAYS * 24 * 60 * 60 * 1000));

        // Delete old cancelled appointments
        const cancelledResult = await Appointment.deleteMany({
            status: 'CANCELLED',
            cancelledAt: { $lt: cancelledCutoff }
        });

        // Delete old completed appointments
        const completedResult = await Appointment.deleteMany({
            status: 'COMPLETED',
            appointmentDate: { $lt: completedCutoff.toISOString().split('T')[0] }
        });

        // Delete old missed appointments
        const missedResult = await Appointment.deleteMany({
            status: { $in: ['MISSED', 'MISSED_TIMEOUT', 'MISSED_EXPIRED'] },
            appointmentDate: { $lt: completedCutoff.toISOString().split('T')[0] }
        });

        const totalDeleted = (cancelledResult.deletedCount || 0) +
                            (completedResult.deletedCount || 0) +
                            (missedResult.deletedCount || 0);

        console.log(`[Appointment Cleanup Job] Completed - Total deleted: ${totalDeleted}`);
        console.log(`  - Cancelled (>${CANCELLED_RETENTION_DAYS}d): ${cancelledResult.deletedCount || 0}`);
        console.log(`  - Completed (>${COMPLETED_RETENTION_DAYS}d): ${completedResult.deletedCount || 0}`);
        console.log(`  - Missed (>${COMPLETED_RETENTION_DAYS}d): ${missedResult.deletedCount || 0}`);

        return {
            total: totalDeleted,
            cancelled: cancelledResult.deletedCount || 0,
            completed: completedResult.deletedCount || 0,
            missed: missedResult.deletedCount || 0
        };
    } catch (error) {
        console.error('[Appointment Cleanup Job] Error:', error);
        throw error;
    }
};

/**
 * Start the appointment cleanup cron job
 * Schedule: Every day at 02:00 EAT (Ethiopian Time)
 * Runs at 2 AM when system usage is typically lowest
 */
export const startAppointmentCleanupJob = () => {
    // Run daily at 02:00 Ethiopian Time
    cron.schedule('0 2 * * *', async () => {
        try {
            await cleanupOldAppointments();
        } catch (error) {
            console.error('[Appointment Cleanup Job] Cron execution error:', error);
        }
    }, {
        timezone: 'Africa/Addis_Ababa'
    });

    console.log('[Appointment Cleanup Job] Scheduled to run daily at 02:00 (8:00 PM Ethiopian night time)');
};
