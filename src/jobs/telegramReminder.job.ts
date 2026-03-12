import cron from 'node-cron';
import Appointment from '../models/Appointment.js';
import { sendTelegramMessage } from '../services/telegram.service.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

/**
 * Telegram Daily Reminder Job
 *
 * Runs at 8 AM Ethiopian Time (05:00 UTC = 0 5 * * *)
 * Sends a morning reminder to customers who have appointments today
 * and have linked their Telegram account.
 */
export const startTelegramReminderJob = () => {
    // 0 5 * * * = 05:00 UTC = 08:00 Africa/Addis_Ababa (UTC+3)
    cron.schedule('0 5 * * *', async () => {
        try {
            const now = new Date();
            console.log(`[Telegram Reminder] Running at ${formatEthiopianLog(now)}`);

            // Today's date range in UTC
            const today = now.toISOString().split('T')[0];
            const dayStart = `${today}T00:00:00.000Z`;
            const dayEnd = `${today}T23:59:59.999Z`;

            const appointments = await Appointment.find({
                status: { $in: ['WAITING', 'SCHEDULED'] },
                appointmentDate: { $gte: dayStart, $lt: dayEnd },
            })
                .populate('userId', 'telegramChatId firstName')
                .populate('serviceId', 'name subCity woreda')
                .lean();

            console.log(`[Telegram Reminder] Found ${appointments.length} appointments for today`);

            let sentCount = 0;

            for (const appointment of appointments as any[]) {
                const user = appointment.userId;
                const service = appointment.serviceId;

                if (!user?.telegramChatId || !service) continue;

                const pad = (n: number) => String(n).padStart(3, '0');
                const location = [service.subCity, service.woreda].filter(Boolean).join(', ');

                const text = `🌅 <b>Good Morning!</b>\n\nYou have an appointment today.\n\n📋 Service: <b>${service.name}</b>\n📍 Location: ${location}\n🎫 Queue Number: <b>#${pad(appointment.queueNumber)}</b>\n\nHave a great day! 🇪🇹`;

                const sent = await sendTelegramMessage(user.telegramChatId, text, 'HTML');
                if (sent) {
                    sentCount++;
                    console.log(`[Telegram Reminder] Sent to chat ${user.telegramChatId} for appointment ${appointment._id}`);
                }
            }

            console.log(`[Telegram Reminder] Completed. Sent: ${sentCount}`);
        } catch (error: any) {
            console.error('[Telegram Reminder] Error:', error.message);
        }
    }, {
        timezone: 'Africa/Addis_Ababa'
    });

    console.log('✓ Telegram daily reminder job started (runs at 08:00 / 2:00 AM Ethiopian day time)');
};