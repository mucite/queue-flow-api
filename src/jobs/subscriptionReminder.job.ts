import cron from 'node-cron';
import ProviderSubscription from '../models/ProviderSubscription.js';
import User from '../models/User.js';
import { sendSMS } from '../services/sms.service.js';
import { formatEthiopianLog } from '../middleware/ethiopianDate.js';
import { getTierPrice } from '../config/subscription.config.js';

/**
 * Subscription Payment Reminder Job
 * Runs daily at 09:00 Ethiopian Time to send payment reminders
 *
 * Features:
 * - Sends reminders at 3 and 1 day before expiration (reduced SMS frequency)
 * - For PROFESSIONAL: Reminds to pay via dashboard
 * - For ENTERPRISE: Notifies admin to prepare invoice and contact customer
 * - Includes amount and expiry date in reminder
 */

const REMINDER_DAYS = [3, 1]; // Days before expiry to send reminders (reduced from 7,3,1)

export const sendPaymentReminders = async () => {
    try {
        const now = new Date();
        const timestamp = formatEthiopianLog(now);
        console.log(`[Payment Reminder Job] Running at ${timestamp}`);

        let remindersCount = 0;
        let adminNotificationsCount = 0;

        for (const days of REMINDER_DAYS) {
            const targetDate = new Date(now);
            targetDate.setDate(targetDate.getDate() + days);

            // Find subscriptions expiring on this target date
            const startOfDay = new Date(targetDate.setHours(0, 0, 0, 0));
            const endOfDay = new Date(targetDate.setHours(23, 59, 59, 999));

            const expiringSubscriptions = await ProviderSubscription.find({
                tier: { $in: ['PROFESSIONAL', 'ENTERPRISE'] },
                status: 'ACTIVE',
                expiresAt: {
                    $gte: startOfDay,
                    $lte: endOfDay
                }
            }).populate('providerId', 'phone businessName firstName fatherName');

            console.log(`[Payment Reminder Job] Found ${expiringSubscriptions.length} subscriptions expiring in ${days} day(s)`);

            for (const subscription of expiringSubscriptions) {
                try {
                    const provider = subscription.providerId as any;
                    if (!provider || !provider.phone) continue;

                    const businessName = provider.businessName || `${provider.firstName} ${provider.fatherName}`;
                    const expiryDate = subscription.expiresAt!.toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric'
                    });

                    if (subscription.tier === 'PROFESSIONAL') {
                        // PROFESSIONAL: Send SMS reminder to provider to pay via Chapa
                        const amount = getTierPrice('PROFESSIONAL');
                        const message = days === 1
                            ? `⚠️ Your PROFESSIONAL plan expires TOMORROW (${expiryDate}). Pay ${amount} ETB at teraye.com to continue service.`
                            : `Your PROFESSIONAL plan expires in ${days} days (${expiryDate}). Pay ${amount} ETB at teraye.com to renew.`;

                        await sendSMS(provider.phone, message);
                        remindersCount++;

                        console.log(`[Payment Reminder Job] Sent PROFESSIONAL reminder to ${businessName} (${days} days)`);
                    } else if (subscription.tier === 'ENTERPRISE') {
                        // ENTERPRISE: Send SMS to provider + notify admin
                        const amount = subscription.amount;

                        // SMS to provider
                        const providerMessage = days === 1
                            ? `Your ENTERPRISE plan expires TOMORROW (${expiryDate}). We'll contact you today.`
                            : `Your ENTERPRISE plan expires in ${days} days (${expiryDate}). We'll contact you soon.`;

                        await sendSMS(provider.phone, providerMessage);
                        remindersCount++;

                        // Notify admin (console log only - no SMS spam to admin)
                        const urgency = days === 1 ? '🚨 URGENT' : '⚠️';
                        console.log(`[Payment Reminder Job] ${urgency} ADMIN: ENTERPRISE "${businessName}" expires in ${days} day(s) (${expiryDate}). Amount: ${amount} ETB.`);

                        // Only send SMS to admin for 1-day urgent reminder (not 3-day)
                        const ADMIN_PHONE = process.env.ADMIN_PHONE;
                        if (ADMIN_PHONE && days === 1) {
                            const adminMessage = `🚨 "${businessName}" ENTERPRISE expires TOMORROW (${expiryDate}). ${amount} ETB. Contact now!`;
                            await sendSMS(ADMIN_PHONE, adminMessage);
                        }

                        adminNotificationsCount++;
                        console.log(`[Payment Reminder Job] Sent ENTERPRISE reminder to ${businessName} + admin notification (${days} days)`);
                    }

                } catch (error) {
                    console.error(`[Payment Reminder Job] Error sending reminder for subscription ${subscription._id}:`, error);
                }
            }
        }

        console.log(`[Payment Reminder Job] Completed - Reminders sent: ${remindersCount}, Admin notifications: ${adminNotificationsCount}`);

        return {
            reminders: remindersCount,
            adminNotifications: adminNotificationsCount
        };
    } catch (error) {
        console.error('[Payment Reminder Job] Error:', error);
        throw error;
    }
};

/**
 * Start the payment reminder cron job
 * Schedule: Every day at 09:00 EAT (Ethiopian Time)
 */
export const startPaymentReminderJob = () => {
    // Run daily at 09:00 Ethiopian Time
    cron.schedule('0 9 * * *', async () => {
        try {
            await sendPaymentReminders();
        } catch (error) {
            console.error('[Payment Reminder Job] Cron execution error:', error);
        }
    }, {
        timezone: 'Africa/Addis_Ababa'
    });

    console.log('[Payment Reminder Job] Scheduled to run daily at 09:00 Ethiopian Time');
};
