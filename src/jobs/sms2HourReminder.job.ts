import cron from 'node-cron';
import Appointment from '../models/Appointment.js';
import { send2HourReminderSMS } from '../services/sms.service.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';

/**
 * SMS 2-Hour Reminder Job
 *
 * ⭐ THE ESSENTIAL FEATURE ⭐
 * Sends SMS 2 hours before appointment time
 * Gives customers time to prepare and travel
 * Reduces no-shows dramatically
 *
 * Runs every 15 minutes to catch appointments in the 2-hour window
 */
export const start2HourReminderJob = () => {
    // Run every 15 minutes
    cron.schedule('*/15 * * * *', async () => {
        try {
            const now = new Date();
            const twoHoursLater = new Date(now.getTime() + 2 * 60 * 60 * 1000); // +2 hours
            const twoHours15Later = new Date(now.getTime() + 135 * 60 * 1000); // +2 hours 15 min

            // Log in Ethiopian timezone with calendar
            const ethTime = formatEthiopianLog(now);
            console.log(`[SMS 2-Hour Reminder] Running at ${ethTime}`);

            // Find appointments in the 2-hour window that haven't received reminder yet
            const upcomingAppointments = await Appointment.find({
                status: 'WAITING',
                appointmentDate: {
                    $gte: twoHoursLater.toISOString(),
                    $lt: twoHours15Later.toISOString()
                },
                sms2HourReminderSent: { $ne: true }
            }).populate('userId serviceId');

            console.log(`[SMS 2-Hour Reminder] Found ${upcomingAppointments.length} appointments needing reminders`);

            for (const appointment of upcomingAppointments) {
                try {
                    const user = appointment.userId as any;
                    const service = appointment.serviceId as any;

                    if (!user || !service) {
                        console.error(`[SMS 2-Hour Reminder] Missing user or service for appointment ${appointment._id}`);
                        continue;
                    }

                    // Format appointment time in Ethiopian timezone
                    const appointmentTime = new Date(appointment.appointmentDate).toLocaleTimeString('en-US', {
                        timeZone: 'Africa/Addis_Ababa',
                        hour: 'numeric',
                        minute: '2-digit',
                        hour12: true
                    });

                    // Send SMS (Note: Window number not included - it's assigned when staff serves)
                    const sent = await send2HourReminderSMS(
                        user.phone,
                        service.name,
                        service.woreda || 'N/A',
                        `#${String(appointment.queueNumber).padStart(3, '0')}`,
                        appointmentTime
                    );

                    if (sent) {
                        // Mark as sent to prevent duplicate SMS
                        appointment.sms2HourReminderSent = true;
                        await appointment.save();

                        console.log(`[SMS 2-Hour Reminder] Sent to ${user.phone} for appointment ${appointment._id}`);
                    } else {
                        console.error(`[SMS 2-Hour Reminder] Failed to send to ${user.phone}`);
                    }
                } catch (error: any) {
                    console.error(`[SMS 2-Hour Reminder] Error processing appointment ${appointment._id}:`, error.message);
                    // Continue with next appointment even if one fails
                }
            }

            console.log(`[SMS 2-Hour Reminder] Completed. Processed ${upcomingAppointments.length} appointments`);
        } catch (error: any) {
            console.error('[SMS 2-Hour Reminder] Critical error:', error.message);
        }
    });

    console.log('✓ SMS 2-hour reminder job started (runs every 15 minutes)');
};