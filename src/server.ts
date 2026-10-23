import mongoose from 'mongoose';
import dotenv from 'dotenv';
import app from './app.js';
import User from './models/User.js';
import Appointment from './models/Appointment.js';
import AppointmentSlot from './models/AppointmentSlot.js';
import SecurityEvent from './models/SecurityEvent.js';
import Subscription from './models/Subscription.js';
import SubscriptionPayment from './models/SubscriptionPayment.js';
import NoShowPolicy from './models/NoShowPolicy.js';
import NoShowRecord from './models/NoShowRecord.js';
import CustomerBlock from './models/CustomerBlock.js';
import Service from './models/Service.js';
import { startAppointmentTimeoutJob } from './jobs/appointmentTimeoutJob.js';
import { startSmartSmsJob } from './jobs/smartSms.job.js';
import { startAppointmentCleanupJob } from './jobs/appointmentCleanup.job.js';
import { startTelegramReminderJob } from './jobs/telegramReminder.job.js';
import { startSubscriptionRenewalJob } from './jobs/subscriptionRenewal.job.js';
import { startProviderNotifyRetryJob } from './jobs/providerNotifyRetry.job.js';
import { startFollowUpReminderJob } from './jobs/followUpReminder.job.js';
import { initRedis, closeRedis } from './config/redis.config.js';
import { getAuditMode } from './config/audit.config.js';
import { validateAndLogEnv } from './config/validateEnv.js';
import { connectDatabase } from './config/database.js';
import { fixBadAppointmentDates } from './utils/fixBadAppointmentDates.js';

dotenv.config();

validateAndLogEnv();

(async () => {
    try {
        await connectDatabase(process.env.MONGO_URI!);

        try {
            await initRedis();
        } catch (error) {
            console.warn('[Redis] Failed to initialize, using in-memory fallback:', error);
        }

        await Promise.all([
            User.syncIndexes(),
            Appointment.syncIndexes(),
            AppointmentSlot.syncIndexes(),
            SecurityEvent.syncIndexes(),
            Subscription.syncIndexes(),
            SubscriptionPayment.syncIndexes(),
            NoShowPolicy.syncIndexes(),
            NoShowRecord.syncIndexes(),
            CustomerBlock.syncIndexes(),
            // createIndexes, not syncIndexes: this collection has never been
            // synced from the schema, so anything built by hand against it
            // would be dropped as "not in the schema".
            Service.createIndexes(),
        ]);

        try {
            await fixBadAppointmentDates();
        } catch (err) {
            console.warn('[fixBadAppointmentDates] migration failed', err);
        }

        const PORT = process.env.PORT || 5000;
        const server = app.listen(PORT, () => {
            console.log(`Server running on port ${PORT}`);
            console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);

            const auditMode = getAuditMode();
            const modeDescriptions = {
                'all': 'all events (verbose)',
                'important': 'important + critical events (~60% reduction)',
                'critical': 'critical events only (~70% reduction)'
            };
            console.log(`[Audit] Mode: ${auditMode} - logging ${modeDescriptions[auditMode]}`);

            // A second copy of the API against the same database (a new host
            // being brought up next to the old one) must not run these too:
            // every reminder SMS would go out twice
            if (process.env.CRON_DISABLED === 'true') {
                console.log('[Cron Job] CRON_DISABLED=true — scheduled jobs not started on this instance');
                return;
            }

            startAppointmentTimeoutJob();
            console.log('[Cron Job] Appointment timeout job started (runs every 15 minutes)');

            startSmartSmsJob();
            console.log('[Cron Job] Smart SMS job started (runs every 10 minutes)');

            startAppointmentCleanupJob();
            console.log('[Cron Job] Appointment cleanup job started (runs daily at 02:00 / 8:00 PM Ethiopian night)');

            startTelegramReminderJob();
            console.log('[Cron Job] Telegram reminder job started (runs daily at 08:00 / 2:00 AM Ethiopian day)');

            startSubscriptionRenewalJob();
            console.log('[Cron Job] Subscription renewal / expiry job started (runs hourly)');

            startProviderNotifyRetryJob();
            console.log('[Cron Job] Provider decision notification retry job started (runs every 15 minutes)');

            startFollowUpReminderJob();
            console.log('[Cron Job] Follow-up reminder job started (runs daily at 17:00, 19:00 and 20:30, retrying failed sends)');
        });

        const gracefulShutdown = async (signal: string) => {
            console.log(`\n${signal} received. Starting graceful shutdown...`);
            server.close(async () => {
                console.log('HTTP server closed');
                try {
                    await closeRedis();
                    console.log('Redis connection closed');
                    await mongoose.connection.close();
                    console.log('MongoDB connection closed');
                    process.exit(0);
                } catch (err) {
                    console.error('Error during shutdown:', err);
                    process.exit(1);
                }
            });

            setTimeout(() => {
                console.error('Forced shutdown after timeout');
                process.exit(1);
            }, 30000);
        };

        process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
        process.on('SIGINT', () => gracefulShutdown('SIGINT'));
    } catch (err) {
        console.error('MongoDB connection error:', err);
        process.exit(1);
    }
})();

process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection at:', promise, 'reason:', reason);
    process.exit(1);
});

process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error);
    process.exit(1);
});
