import cron from 'node-cron';
import Appointment from '../models/Appointment.js';
import { analyzeQueuePosition, getQueueSpeed } from '../services/smartSms.service.js';
import { sendSmartQueueSMS } from '../services/sms.service.js';
import { sendTelegramMessage } from '../services/telegram.service.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';
import { hasTurnNearSms, releaseSms, reserveSms } from '../services/subscription.service.js';
import { formatTicket } from '../utils/ticket.js';

/**
 * Smart Queue Notification Job
 *
 * ⭐ INTELLIGENT NOTIFICATION WITH TRAVEL TIME ⭐
 * Sends notifications based on real-time queue position + customer travel time
 * Ensures customers arrive 20-45 mins before their turn (not hours early!)
 * Runs every 10 minutes for real-time accuracy
 *
 * Notification priority:
 * 1. Telegram (if user has linked their account) — instant, free, rich text
 * 2. SMS (fallback if Telegram fails, or user has no Telegram link)
 *
 * Algorithm:
 * 1. Find all WAITING appointments for today
 * 2. For each: calculate queue position and estimated wait
 * 3. Calculate: arrival_buffer = queue_wait - travel_time
 * 4. Notify if arrival_buffer is 20-45 minutes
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
            console.log(`[Smart Notify] Running at ${ethTime}`);

            // Find all WAITING appointments for today
            const today = new Date().toISOString().split('T')[0];
            const dayStart = `${today}T00:00:00.000Z`;
            const dayEnd = `${today}T23:59:59.999Z`;

            // Include SCHEDULED (Chapa-paid) alongside WAITING — both need queue timing notification
            const waitingAppointments = await Appointment.find({
                status: { $in: ['WAITING', 'SCHEDULED'] },
                appointmentDate: { $gte: dayStart, $lt: dayEnd },
                smartSmsSent: { $ne: true } // Not sent yet
            }).populate('userId serviceId').lean();

            console.log(`[Smart Notify] Found ${waitingAppointments.length} appointments to check`);

            let sentCount = 0;
            let skippedCount = 0;

            // Process all appointments in parallel with Promise.allSettled
            const results = await Promise.allSettled(
                waitingAppointments.map(async (appointment: any) => {
                    const user = appointment.userId;
                    const service = appointment.serviceId;

                    if (!user || !service) {
                        console.error(`[Smart Notify] Missing user or service for appointment ${appointment._id}`);
                        return { success: false, appointmentId: appointment._id };
                    }

                    // Analyze queue position
                    const analysis = await analyzeQueuePosition(String(appointment._id));

                    if (!analysis) {
                        console.error(`[Smart Notify] Analysis failed for appointment ${appointment._id}`);
                        return { success: false, appointmentId: appointment._id };
                    }

                    // Factor in travel time for smarter notification
                    const travelTime = appointment.estimatedTravelMinutes || 15;
                    const arrivalBuffer = analysis.estimatedWaitMin - travelTime;

                    // Send SMS when: queue_wait - travel_time = 20-45 mins
                    const shouldSendWithTravel = arrivalBuffer >= 20 && arrivalBuffer <= 45;

                    if (!shouldSendWithTravel) {
                        return { success: false, appointmentId: appointment._id, reason: 'skipped' };
                    }

                    const lang: 'am' | 'en' = user.preferredLanguage || 'am';
                    const queueSpeed = getQueueSpeed(analysis.peopleAhead, analysis.estimatedWaitMin, lang);
                    const queueNumberFormatted = formatTicket(appointment.queueNumber);
                    const aheadMsg = analysis.peopleAhead > 0 ? `${analysis.peopleAhead}` : '0';

                    // ── Notification priority: Telegram first, SMS as fallback ──

                    // 1. Try Telegram for linked users
                    if (user.telegramChatId) {
                        const tgMessages = {
                            am: `<b>ተርዎ እየቀረበ ነው!</b>\n\nአገልግሎት: ${service.name}\nተራ ቁጥር: <b>${queueNumberFormatted}</b>\nየሚጠበቀው ጊዜ: ~${analysis.estimatedWaitMin} ደቂቃ\n${analysis.peopleAhead > 0 ? `${aheadMsg} ሰዎች ቀድምዎታል` : 'እርስዎ ቀጣይ ናቸው!'}`,
                            en: `<b>Your turn is approaching!</b>\n\nService: ${service.name}\nQueue: <b>${queueNumberFormatted}</b>\nEstimated wait: ~${analysis.estimatedWaitMin} min\n${analysis.peopleAhead > 0 ? `${aheadMsg} people ahead` : "You're next!"}`,
                        };
                        const tgSent = await sendTelegramMessage(user.telegramChatId, tgMessages[lang], 'HTML');
                        if (tgSent) {
                            console.log(`[Smart Notify] Telegram sent for appointment ${appointment._id}`);
                            return { success: true, appointmentId: appointment._id, channel: 'TELEGRAM' as const };
                        }
                        console.warn(`[Smart Notify] Telegram failed for appointment ${appointment._id}, falling back to SMS`);
                    }

                    // 2. SMS fallback: Clinic Plus and up, from the plan's monthly SMS allowance
                    if (!service.providerUserId) {
                        return { success: false, appointmentId: appointment._id, reason: 'skipped' };
                    }
                    const providerId = String(service.providerUserId);
                    if (!(await hasTurnNearSms(providerId)) || !(await reserveSms(providerId))) {
                        console.log(`[Smart Notify] SMS skipped for appointment ${appointment._id}: not on this plan, or this month's SMS are used`);
                        return { success: false, appointmentId: appointment._id, reason: 'skipped' };
                    }

                    const smsSent = await sendSmartQueueSMS(
                        user.phone,
                        service.name,
                        service.woreda || 'N/A',
                        queueNumberFormatted,
                        analysis.estimatedWaitMin,
                        analysis.peopleAhead,
                        queueSpeed,
                        user.preferredLanguage || 'am'
                    );

                    if (smsSent) {
                        console.log(`[Smart Notify] SMS sent for appointment ${appointment._id}`);
                        return { success: true, appointmentId: appointment._id, channel: 'SMS' as const };
                    }
                    await releaseSms(providerId);

                    console.error(`[Smart Notify] All channels failed for appointment ${appointment._id}`);
                    return { success: false, appointmentId: appointment._id };
                })
            );

            // Collect successfully sent appointment IDs for bulk update
            const sentAppointmentIds: Record<'TELEGRAM' | 'SMS', any[]> = { TELEGRAM: [], SMS: [] };
            results.forEach((result) => {
                if (result.status === 'fulfilled') {
                    const { success, appointmentId, reason, channel } = result.value as { success: boolean; appointmentId: any; reason?: string; channel?: 'TELEGRAM' | 'SMS' };
                    if (success && channel) {
                        sentAppointmentIds[channel].push(appointmentId);
                        sentCount++;
                    } else if (reason === 'skipped') {
                        skippedCount++;
                    }
                } else {
                    console.error(`[Smart Notify] Promise rejected:`, result.reason);
                }
            });

            // Bulk update all sent appointments in one DB operation
            // The channel is kept so SMS reminders can be counted against the plan's cap
            for (const channel of ['TELEGRAM', 'SMS'] as const) {
                const ids = sentAppointmentIds[channel];
                if (ids.length === 0) continue;
                await Appointment.updateMany(
                    { _id: { $in: ids } },
                    { $set: { smartSmsSent: true, smartSmsChannel: channel } }
                );
                console.log(`[Smart Notify] Bulk updated ${ids.length} appointments as sent by ${channel}`);
            }

            console.log(`[Smart Notify] Completed. Sent: ${sentCount}, Skipped: ${skippedCount}`);
        } catch (error: any) {
            console.error('[Smart SMS] Critical error:', error.message);
        }
    });

    console.log('✓ Smart SMS job started (runs every 10 minutes)');
};