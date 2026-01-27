import mongoose from 'mongoose';
import dotenv from 'dotenv';
import app from '../src/app';
import type { Request, Response } from 'express';

dotenv.config();

// Cache MongoDB connection
let cachedConnection: typeof mongoose | null = null;

// MongoDB connection options optimized for serverless
const mongoOptions = {
    maxPoolSize: 10,  // Lower pool size for serverless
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

    // Sync indexes (only on cold start)
    const models = mongoose.modelNames();
    await Promise.all(
        models.map(modelName => mongoose.model(modelName).syncIndexes())
    );

    return cachedConnection;
}

// Vercel serverless function handler
export default async function handler(req: Request, res: Response) {
    try {
        await connectToDatabase();
        return app(req, res);
    } catch (error) {
        console.error('Database connection error:', error);
        return res.status(500).json({
            error: 'Internal Server Error',
            message: 'Failed to connect to database'
        });
    }
}