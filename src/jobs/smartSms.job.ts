import cron from 'node-cron';
import Appointment from '../models/Appointment.js';
import { analyzeQueuePosition, getQueueSpeed, formatQueuePosition } from '../services/smartSms.service.js';
import { sendSmartQueueSMS } from '../services/sms.service.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

/**
 * Smart Queue SMS Job
 *
 * ⭐ INTELLIGENT NOTIFICATION WITH TRAVEL TIME ⭐
 * Sends SMS based on real-time queue position + customer travel time
 * Ensures customers arrive 20-45 mins before their turn (not hours early!)
 * Runs every 10 minutes for real-time accuracy
 *
 * Algorithm:
 * 1. Find all WAITING appointments for today
 * 2. For each: calculate queue position and estimated wait
 * 3. Calculate: arrival_buffer = queue_wait - travel_time
 * 4. Send SMS if arrival_buffer is 20-45 minutes
 * 5. Mark as sent to prevent duplicates
 *
 * Example: Customer 2 hours away, queue wait 150 mins
 * → arrival_buffer = 150 - 120 = 30 mins ✅ SEND
 * → Customer travels 2 hrs, arrives 30 min before turn
 */
export const startSmartSmsJob = () => {
    // Run every 10 minutes (more frequent than the old 15-min job)
    cron.schedule('*/10 * * * *', async () => {
        try {
            const now = new Date();
            const ethTime = formatEthiopianLog(now);
            console.log(`[Smart SMS] Running at ${ethTime}`);

            // Check if within SMS sending hours (6 AM - 8 PM Ethiopian Time)
            const ethiopianHour = new Date(now.toLocaleString('en-US', { timeZone: 'Africa/Addis_Ababa' })).getHours();
            if (ethiopianHour < 6 || ethiopianHour >= 20) {
                console.log(`[Smart SMS] Outside work hours (${ethiopianHour}:00 Ethiopian Time). Skipping SMS notifications.`);
                return;
            }

            // Find all WAITING appointments for today
            const today = new Date().toISOString().split('T')[0];
            const dayStart = `${today}T00:00:00.000Z`;
            const dayEnd = `${today}T23:59:59.999Z`;

            const waitingAppointments = await Appointment.find({
                status: 'WAITING',
                appointmentDate: { $gte: dayStart, $lt: dayEnd },
                smartSmsSent: { $ne: true } // Not sent yet
            }).populate('userId serviceId').lean();

            console.log(`[Smart SMS] Found ${waitingAppointments.length} appointments to check`);

            let sentCount = 0;
            let skippedCount = 0;

            // Process all appointments in parallel with Promise.allSettled
            const results = await Promise.allSettled(
                waitingAppointments.map(async (appointment: any) => {
                    const user = appointment.userId;
                    const service = appointment.serviceId;

                    if (!user || !service) {
                        console.error(`[Smart SMS] Missing user or service for appointment ${appointment._id}`);
                        return { success: false, appointmentId: appointment._id };
                    }

                    // Analyze queue position
                    const analysis = await analyzeQueuePosition(String(appointment._id));

                    if (!analysis) {
                        console.error(`[Smart SMS] Analysis failed for appointment ${appointment._id}`);
                        return { success: false, appointmentId: appointment._id };
                    }

                    // Factor in travel time for smarter notification
                    const travelTime = appointment.estimatedTravelMinutes || 15;
                    const arrivalBuffer = analysis.estimatedWaitMin - travelTime;

                    // Send SMS when: queue_wait - travel_time = 20-45 mins
                    const shouldSendWithTravel = arrivalBuffer >= 20 && arrivalBuffer <= 45;

                    // Log decision with travel time context
                    console.log(`[Smart SMS] Appointment ${appointment._id}: Queue ${analysis.estimatedWaitMin}min, Travel ${travelTime}min, Buffer ${arrivalBuffer}min - ${shouldSendWithTravel ? 'SEND' : 'SKIP'}`);

                    if (!shouldSendWithTravel) {
                        return { success: false, appointmentId: appointment._id, reason: 'skipped' };
                    }

                    // Send SMS notification with travel-aware message
                    const queueSpeed = getQueueSpeed(analysis.peopleAhead, analysis.estimatedWaitMin);
                    const queueNumberFormatted = `#${String(appointment.queueNumber).padStart(3, '0')}`;

                    // Calculate when customer should arrive (queue wait - travel time)
                    const recommendedArrival = Math.max(arrivalBuffer, 15); // At least 15 min before

                    const sent = await sendSmartQueueSMS(
                        user.phone,
                        service.name,
                        service.woreda || 'N/A',
                        queueNumberFormatted,
                        analysis.estimatedWaitMin,
                        analysis.peopleAhead,
                        queueSpeed
                    );

                    if (sent) {
                        console.log(`[Smart SMS] ✓ Sent to ${user.phone} - Queue: ${analysis.estimatedWaitMin}min, Travel: ${travelTime}min, Arrive in: ${recommendedArrival}min`);
                        return { success: true, appointmentId: appointment._id };
                    } else {
                        console.error(`[Smart SMS] ✗ Failed to send to ${user.phone}`);
                        return { success: false, appointmentId: appointment._id };
                    }
                })
            );

            // Collect successfully sent appointment IDs for bulk update
            const sentAppointmentIds: any[] = [];
            results.forEach((result) => {
                if (result.status === 'fulfilled') {
                    const { success, appointmentId, reason } = result.value;
                    if (success) {
                        sentAppointmentIds.push(appointmentId);
                        sentCount++;
                    } else if (reason === 'skipped') {
                        skippedCount++;
                    }
                } else {
                    console.error(`[Smart SMS] Promise rejected:`, result.reason);
                }
            });

            // Bulk update all sent appointments in one DB operation
            if (sentAppointmentIds.length > 0) {
                await Appointment.updateMany(
                    { _id: { $in: sentAppointmentIds } },
                    { $set: { smartSmsSent: true } }
                );
                console.log(`[Smart SMS] Bulk updated ${sentAppointmentIds.length} appointments as sent`);
            }

            console.log(`[Smart SMS] Completed. Sent: ${sentCount}, Skipped: ${skippedCount}`);
        } catch (error: any) {
            console.error('[Smart SMS] Critical error:', error.message);
        }
    });

    console.log('✓ Smart SMS job started (runs every 10 minutes)');
};