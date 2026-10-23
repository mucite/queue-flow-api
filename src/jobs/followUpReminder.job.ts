import cron from 'node-cron';
import Appointment from '../models/Appointment.js';
import { notifyFollowUp } from '../services/followUp.service.js';

/**
 * Follow-up reminder: every evening at 17:00 in Addis (11:00 ከቀኑ), remind
 * patients whose follow-up visit is tomorrow. Each is sent once.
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
                // Marked either way, so a patient is never reminded twice
                await Appointment.updateOne({ _id: a._id }, {
                    $set: { followUpReminderAt: new Date(), ...(channel && { followUpReminderChannel: channel }) },
                });
                if (channel) sent++;
            }
            console.log(`[Follow-up Reminder] ${due.length} due tomorrow, ${sent} reminded`);
        } catch (error: any) {
            console.error('[Follow-up Reminder] Error:', error.message);
        }
};

export const startFollowUpReminderJob = () => {
    cron.schedule('0 17 * * *', runFollowUpReminders, { timezone: 'Africa/Addis_Ababa' });
};
