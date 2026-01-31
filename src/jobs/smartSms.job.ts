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
            }).populate('userId serviceId');

            console.log(`[Smart SMS] Found ${waitingAppointments.length} appointments to check`);

            let sentCount = 0;
            let skippedCount = 0;

            for (const appointment of waitingAppointments) {
                try {
                    const user = appointment.userId as any;
                    const service = appointment.serviceId as any;

                    if (!user || !service) {
                        console.error(`[Smart SMS] Missing user or service for appointment ${appointment._id}`);
                        continue;
                    }

                    // Analyze queue position
                    const analysis = await analyzeQueuePosition(String(appointment._id));

                    if (!analysis) {
                        console.error(`[Smart SMS] Analysis failed for appointment ${appointment._id}`);
                        continue;
                    }

                    // Factor in travel time for smarter notification
                    const travelTime = (appointment as any).estimatedTravelMinutes || 15;
                    const arrivalBuffer = analysis.estimatedWaitMin - travelTime;

                    // Send SMS when: queue_wait - travel_time = 20-45 mins
                    // This means customer arrives 20-45 mins before their turn
                    const shouldSendWithTravel = arrivalBuffer >= 20 && arrivalBuffer <= 45;

                    // Log decision with travel time context
                    console.log(`[Smart SMS] Appointment ${appointment._id}: Queue ${analysis.estimatedWaitMin}min, Travel ${travelTime}min, Buffer ${arrivalBuffer}min - ${shouldSendWithTravel ? 'SEND' : 'SKIP'}`);

                    if (!shouldSendWithTravel) {
                        skippedCount++;
                        continue;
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
                        // Mark as sent
                        appointment.smartSmsSent = true;
                        await appointment.save();

                        sentCount++;
                        console.log(`[Smart SMS] ✓ Sent to ${user.phone} - Queue: ${analysis.estimatedWaitMin}min, Travel: ${travelTime}min, Arrive in: ${recommendedArrival}min`);
                    } else {
                        console.error(`[Smart SMS] ✗ Failed to send to ${user.phone}`);
                    }
                } catch (error: any) {
                    console.error(`[Smart SMS] Error processing appointment ${appointment._id}:`, error.message);
                    // Continue with the next appointment
                }
            }

            console.log(`[Smart SMS] Completed. Sent: ${sentCount}, Skipped: ${skippedCount}`);
        } catch (error: any) {
            console.error('[Smart SMS] Critical error:', error.message);
        }
    });

    console.log('✓ Smart SMS job started (runs every 10 minutes)');
};