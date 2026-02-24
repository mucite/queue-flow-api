import cron from 'node-cron';
import Payment from '../models/Payment.js';
import AppointmentSlot from '../models/AppointmentSlot.js';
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

            // Step 1: Fetch expiring payments before marking them — we need their slot
            // coordinates to decrement AppointmentSlot.bookedCount afterwards.
            const expiredPayments = await Payment.find(
                { status: 'PENDING', reservedUntil: { $lt: now } },
                { 'appointmentData.serviceId': 1, 'appointmentData.appointmentDate': 1 }
            ).lean();

            if (expiredPayments.length === 0) return;

            // Step 2: Atomically expire them (re-check status to avoid double-expiry race)
            const expiredIds = expiredPayments.map(p => p._id);
            const result = await Payment.updateMany(
                { _id: { $in: expiredIds }, status: 'PENDING' },
                { $set: { status: 'EXPIRED', reservedUntil: undefined } }
            );

            // Step 3: Release each slot — decrement bookedCount with $gt:0 guard
            // to prevent negative counts if a slot was already decremented.
            if (result.modifiedCount > 0) {
                await Promise.allSettled(
                    expiredPayments.map(p =>
                        AppointmentSlot.findOneAndUpdate(
                            {
                                serviceId: p.appointmentData.serviceId,
                                appointmentDate: p.appointmentData.appointmentDate,
                                bookedCount: { $gt: 0 }
                            },
                            { $inc: { bookedCount: -1 } }
                        ).catch(err =>
                            console.error(`[Payment Reservation Job] Failed to release slot for payment ${p._id}:`, err)
                        )
                    )
                );

                console.log(`[Payment Reservation Job] Expired ${result.modifiedCount} reservations and released slots at ${timestamp}`);
            }
        } catch (error) {
            console.error('[Payment Reservation Job] Error:', error);
        }
    });

    console.log('[Payment Reservation Job] Scheduled to run every 2 minutes');
};