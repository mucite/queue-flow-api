import cron from 'node-cron';
import { processAppointmentTimeouts } from '../services/appointmentTimeout.service.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

export const startAppointmentTimeoutJob = () => {
    cron.schedule('*/15 * * * *', async () => {
        const timestamp = formatEthiopianLog();
        try {
            const stats = await processAppointmentTimeouts();
            console.log(`[Appointment Timeout Job] Completed at ${timestamp}:`, stats);
        } catch (error) {
            console.error('[Appointment Timeout Job] Error:', error);
        }
    });
    console.log('[Cron Job] Appointment Timeout Job Scheduled (every 15 minutes)');
};

export const triggerAppointmentTimeoutCheck = async () => {
    return processAppointmentTimeouts();
};
