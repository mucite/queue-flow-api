import mongoose from 'mongoose';
import dotenv from 'dotenv';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { processAppointmentTimeouts } from '../../src/services/appointmentTimeout.service';

dotenv.config();

// Cache MongoDB connection
let cachedConnection: typeof mongoose | null = null;

const mongoOptions = {
    maxPoolSize: 10,
    minPoolSize: 1,
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 45000,
    family: 4,
    retryWrites: true,
    retryReads: true,
};

async function connectToDatabase() {
    if (cachedConnection && mongoose.connection.readyState === 1) {
        console.log('Using cached MongoDB connection');
        return cachedConnection;
    }

    console.log('Creating new MongoDB connection');
    cachedConnection = await mongoose.connect(process.env.MONGO_URI!, mongoOptions);

    // Sync indexes
    const models = mongoose.modelNames();
    await Promise.all(
        models.map(modelName => mongoose.model(modelName).syncIndexes())
    );

    return cachedConnection;
}

/**
 * Vercel Cron Job Handler for Appointment Timeouts
 *
 * Security: Vercel automatically adds Authorization header with Bearer token
 * Docs: https://vercel.com/docs/cron-jobs#securing-cron-jobs
 */
export default async function handler(
    req: VercelRequest,
    res: VercelResponse
) {
    const timestamp = new Date().toISOString();

    // Verify request is from Vercel Cron (Vercel adds this header automatically)
    const authHeader = req.headers.authorization;
    const cronSecret = process.env.CRON_SECRET;

    if (cronSecret) {
        // If CRON_SECRET is set, verify it matches
        if (authHeader !== `Bearer ${cronSecret}`) {
            console.error('[Cron] Unauthorized access attempt');
            return res.status(401).json({
                error: 'Unauthorized',
                message: 'Invalid cron secret'
            });
        }
    } else {
        // If no CRON_SECRET, only allow POST requests (Vercel cron uses POST)
        if (req.method !== 'POST') {
            return res.status(405).json({
                error: 'Method Not Allowed',
                message: 'This endpoint only accepts POST requests from Vercel Cron'
            });
        }
    }

    console.log(`[Cron Job] Appointment Timeout Check Started: ${timestamp}`);

    try {
        // Connect to database
        await connectToDatabase();

        // Run the timeout processing
        const stats = await processAppointmentTimeouts();

        console.log(`[Cron Job] Completed:`, {
            timestamp,
            softReminders: stats.softReminders,
            hardTimeouts: stats.hardTimeouts,
            oldCleanups: stats.oldCleanups,
            totalRefunded: `${stats.totalRefunded} Birr`
        });

        // Return success response
        return res.status(200).json({
            success: true,
            timestamp,
            stats: {
                softReminders: stats.softReminders,
                hardTimeouts: stats.hardTimeouts,
                oldCleanups: stats.oldCleanups,
                totalRefunded: stats.totalRefunded
            }
        });

    } catch (error) {
        console.error('[Cron Job] Error processing appointment timeouts:', error);

        return res.status(500).json({
            success: false,
            error: 'Internal Server Error',
            message: error instanceof Error ? error.message : 'Unknown error occurred',
            timestamp
        });
    }
}