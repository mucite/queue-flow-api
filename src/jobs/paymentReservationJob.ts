import cron from 'node-cron';
import Payment from '../models/Payment.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

/**
 * Expire old payment reservations
 * Runs every 2 minutes to release slots from abandoned/expired payments
 */
export const startPaymentReservationJob = () => {
    // Run every 2 minutes
    cron.schedule('*/2 * * * *', async () => {
        try {
            const now = new Date();
            const timestamp = formatEthiopianLog(now);

            // Find payments with expired reservations that are still PENDING
            const result = await Payment.updateMany(
                {
                    status: 'PENDING',
                    reservedUntil: { $lt: now }
                },
                {
                    $set: {
                        status: 'EXPIRED',
                        reservedUntil: undefined
                    }
                }
            );

            if (result.modifiedCount > 0) {
                console.log(`[Payment Reservation Job] Expired ${result.modifiedCount} old payment reservations at ${timestamp}`);
            }
        } catch (error) {
            console.error('[Payment Reservation Job] Error:', error);
        }
    });

    console.log('[Payment Reservation Job] Scheduled to run every 2 minutes');
};