import cron from 'node-cron';
import Appointment from '../models/Appointment.js';
import { notifyFollowUp } from '../services/followUp.service.js';

/**
 * Follow-up reminder: in the evening in Addis, remind patients whose
 * follow-up visit is tomorrow. Runs at 17:00 (11:00 ከቀኑ) and again at 19:00
 * and 20:30, so a send that failed (Telegram or the SMS gateway down) is tried
 * again the same evening. Each patient is reminded once.
 */
export const runFollowUpReminders = async () => {
        try {
            const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa' })
                .format(new Date(Date.now() + 24 * 3600e3));
            const due = await Appointment.find({
                followUpOf: { $exists: true },
                status: 'SCHEDULED',
                followUpReminderAt: { $exists: false },
                appointmentDate: {
                    $gte: new Date(`${tomorrow}T00:00:00.000+03:00`).toISOString(),
                    $lte: new Date(`${tomorrow}T23:59:59.999+03:00`).toISOString(),
                },
            }).select('_id').lean();

            let sent = 0;
            for (const a of due) {
                const channel = await notifyFollowUp(a._id, 'reminder').catch(() => null);
                // A failed send stays unmarked for the next run tonight
                if (!channel) continue;
                await Appointment.updateOne({ _id: a._id }, {
                    $set: { followUpReminderAt: new Date(), ...(channel !== 'NONE' && { followUpReminderChannel: channel }) },
                });
                if (channel !== 'NONE') sent++;
            }
            console.log(`[Follow-up Reminder] ${due.length} due tomorrow, ${sent} reminded`);
        } catch (error: any) {
            console.error('[Follow-up Reminder] Error:', error.message);
        }
};

export const startFollowUpReminderJob = () => {
    for (const at of ['0 17 * * *', '0 19 * * *', '30 20 * * *']) {
        cron.schedule(at, runFollowUpReminders, { timezone: 'Africa/Addis_Ababa' });
    }
};
