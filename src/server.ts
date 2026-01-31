import mongoose from 'mongoose';
import dotenv from 'dotenv';
import app from './app.js';
import User from './models/User.js';
import Appointment from './models/Appointment.js';
import AppointmentSlot from './models/AppointmentSlot.js';
import ProviderPayout from './models/ProviderPayout.js';
import ProviderSubscription from './models/ProviderSubscription.js';
import PlatformWithdrawal from './models/PlatformWithdrawal.js';
import Payment from './models/Payment.js';
import Dispute from './models/Dispute.js';
import SecurityEvent from './models/SecurityEvent.js';
import BookingFeeRequest from './models/BookingFeeRequest.js';
import PenaltyRequest from './models/PenaltyRequest.js';
import { startAppointmentTimeoutJob } from './jobs/appointmentTimeoutJob.js';
import { startPaymentReservationJob } from './jobs/paymentReservationJob.js';
import { start2HourReminderJob } from './jobs/sms2HourReminder.job.js';
import { startSmartSmsJob } from './jobs/smartSms.job.js';
import { startSubscriptionExpiryJob } from './jobs/subscriptionExpiry.job.js';
import { startSubscriptionRenewalJob } from './jobs/subscriptionRenewal.job.js';
import { getRedisClient, closeRedis } from './config/redis.config.js';
import { getAuditMode } from './config/audit.config.js';
dotenv.config();

// MongoDB connection options for production scalability
const mongoOptions = {
    maxPoolSize: process.env.MONGO_POOL_SIZE ? parseInt(process.env.MONGO_POOL_SIZE) : 100,
    minPoolSize: process.env.MONGO_MIN_POOL_SIZE ? parseInt(process.env.MONGO_MIN_POOL_SIZE) : 10,
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 45000,
    family: 4, // Use IPv4
    retryWrites: true,
    retryReads: true,
};

mongoose.connect(process.env.MONGO_URI!, mongoOptions)
    .then(async ()=>{
        console.log(`MongoDB connected: ${mongoose.connection.name}`);
        console.log(`MongoDB Pool Size: ${mongoOptions.maxPoolSize}`);
        console.log(`MongoDB URI: ${process.env.MONGO_URI}`);

        // Initialize Redis client
        try {
            const redis = getRedisClient();
            await redis.connect();
            console.log('[Redis] Client initialized');
        } catch (error) {
            console.warn('[Redis] Failed to initialize, using in-memory fallback:', error);
        }

        // Sync indexes in parallel for faster startup
        await Promise.all([
            User.syncIndexes(),
            Appointment.syncIndexes(),
            AppointmentSlot.syncIndexes(),
            ProviderPayout.syncIndexes(),
            ProviderSubscription.syncIndexes(),
            PlatformWithdrawal.syncIndexes(),
            Payment.syncIndexes(),
            Dispute.syncIndexes(),
            SecurityEvent.syncIndexes(),
            BookingFeeRequest.syncIndexes(),
            PenaltyRequest.syncIndexes(),
        ]);

        const PORT = process.env.PORT || 5000;
        const server = app.listen(PORT, () => {
            console.log(`Server running on port ${PORT}`);
            console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);

            // Log audit configuration
            const auditMode = getAuditMode();
            const modeDescriptions = {
                'all': 'all events (verbose)',
                'important': 'important + critical events (~60% reduction)',
                'critical': 'critical events only (~70% reduction)'
            };
            console.log(`[Audit] Mode: ${auditMode} - logging ${modeDescriptions[auditMode]}`);

            // Start background jobs
            startAppointmentTimeoutJob();
            console.log('[Cron Job] Appointment timeout job started (runs every 15 minutes)');

            startPaymentReservationJob();
            console.log('[Cron Job] Payment reservation expiry job started (runs every 2 minutes)');

            start2HourReminderJob();
            console.log('[Cron Job] SMS 2-hour reminder job started (runs every 15 minutes)');

            startSmartSmsJob();
            console.log('[Cron Job] Smart SMS job started (runs every 10 minutes)');

            startSubscriptionExpiryJob();
            console.log('[Cron Job] Subscription expiry job started (runs daily at 00:05 Ethiopian Time)');

            startSubscriptionRenewalJob();
            console.log('[Cron Job] Subscription renewal job started (runs monthly on 1st at 00:00 Ethiopian Time)');
        });

        // Graceful shutdown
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

            // Force shutdown after 30 seconds
            setTimeout(() => {
                console.error('Forced shutdown after timeout');
                process.exit(1);
            }, 30000);
        };

        process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
        process.on('SIGINT', () => gracefulShutdown('SIGINT'));
    })
    .catch(err=>{
        console.error('MongoDB connection error:', err);
        process.exit(1);
    });

// Handle unhandled rejections
process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection at:', promise, 'reason:', reason);
    process.exit(1);
});

process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error);
    process.exit(1);
});
