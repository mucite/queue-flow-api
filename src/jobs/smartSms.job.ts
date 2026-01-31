import cron from 'node-cron';
import Appointment from '../models/Appointment.js';
import { analyzeQueuePosition, getQueueSpeed, formatQueuePosition } from '../services/smartSms.service.js';
import { sendSmartQueueSMS } from '../services/sms.service.js';
import { sendQueueNotificationTelegram } from '../services/telegram.service.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

/**
 * Smart Queue SMS Job
 *
 * ⭐ INTELLIGENT NOTIFICATION ⭐
 * Sends SMS based on real-time queue position
 * Adapts to queue speed automatically
 * Runs every 10 minutes for real-time accuracy
 *
 * Algorithm:
 * 1. Find all WAITING appointments for today
 * 2. For each: calculate queue position and estimated wait
 * 3. Send SMS if wait time is 30-45 minutes
 * 4. Mark as sent to prevent duplicates
 */
export const startSmartSmsJob = () => {
    // Run every 10 minutes (more frequent than old 15-min job)
    cron.schedule('*/10 * * * *', async () => {
        try {
            const now = new Date();
            const ethTime = formatEthiopianLog(now);
            console.log(`[Smart SMS] Running at ${ethTime}`);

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

                    // Log decision
                    console.log(`[Smart SMS] Appointment ${appointment._id}: ${analysis.reason}`);

                    if (!analysis.shouldSend) {
                        skippedCount++;
                        continue;
                    }

                    // Send notification: Telegram first, SMS as fallback
                    const queueSpeed = getQueueSpeed(analysis.peopleAhead, analysis.estimatedWaitMin);
                    const queueNumberFormatted = `#${String(appointment.queueNumber).padStart(3, '0')}`;

                    let sent = false;

                    // Try Telegram first if user has a linked account
                    if (user.telegramChatId) {
                        sent = await sendQueueNotificationTelegram(
                            user.telegramChatId,
                            service.name,
                            service.woreda || 'N/A',
                            queueNumberFormatted,
                            analysis.estimatedWaitMin,
                            analysis.peopleAhead,
                            queueSpeed
                        );

                        if (sent) {
                            console.log(`[Smart SMS] ✓ Sent via Telegram to chat ${user.telegramChatId}`);
                        } else {
                            console.log(`[Smart SMS] ⚠ Telegram failed, falling back to SMS`);
                        }
                    }

                    // Fallback to SMS if Telegram failed or not linked
                    if (!sent) {
                        sent = await sendSmartQueueSMS(
                            user.phone,
                            service.name,
                            service.woreda || 'N/A',
                            queueNumberFormatted,
                            analysis.estimatedWaitMin,
                            analysis.peopleAhead,
                            queueSpeed
                        );
                    }

                    if (sent) {
                        // Mark as sent
                        appointment.smartSmsSent = true;
                        await appointment.save();

                        sentCount++;
                        console.log(`[Smart SMS] ✓ Sent to ${user.phone} - ${analysis.estimatedWaitMin}min, ${analysis.peopleAhead} ahead`);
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