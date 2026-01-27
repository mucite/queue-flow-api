import mongoose from 'mongoose';
import dotenv from 'dotenv';
import app from './app';
import User from './models/User';
import Appointment from './models/Appointment';
import AppointmentSlot from './models/AppointmentSlot';
import ProviderPayout from './models/ProviderPayout';
import TopUpRequest from './models/TopUpRequest';
import ProviderSubscription from './models/ProviderSubscription';
import PlatformWithdrawal from './models/PlatformWithdrawal';
import { startAppointmentTimeoutJob } from './jobs/appointmentTimeoutJob';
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

        // Sync indexes in parallel for faster startup
        await Promise.all([
            User.syncIndexes(),
            Appointment.syncIndexes(),
            AppointmentSlot.syncIndexes(),
            ProviderPayout.syncIndexes(),
            TopUpRequest.syncIndexes(),
            ProviderSubscription.syncIndexes(),
            PlatformWithdrawal.syncIndexes(),
        ]);

        const PORT = process.env.PORT || 5000;
        const server = app.listen(PORT, () => {
            console.log(`Server running on port ${PORT}`);
            console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);

            // Start appointment timeout background job (local development only)
            // On Vercel, use Vercel Cron Jobs instead (see api/cron/appointment-timeout.ts)
            if (process.env.NODE_ENV !== 'production') {
                startAppointmentTimeoutJob();
                console.log('[Dev Mode] node-cron job started');
            } else {
                console.log('[Production] Using Vercel Cron Jobs (node-cron disabled)');
            }
        });

        // Graceful shutdown
        const gracefulShutdown = async (signal: string) => {
            console.log(`\n${signal} received. Starting graceful shutdown...`);
            server.close(async () => {
                console.log('HTTP server closed');
                try {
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
