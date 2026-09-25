import mongoose from 'mongoose';

/**
 * Database configuration with optimized connection pool settings
 */
const databaseConfig = {
    // Connection pool configuration
    poolSize: parseInt(process.env.DB_POOL_SIZE || '10'),
    maxPoolSize: parseInt(process.env.DB_MAX_POOL_SIZE || '100'),
    minPoolSize: parseInt(process.env.DB_MIN_POOL_SIZE || '5'),

    // Socket and timeout settings
    socketTimeoutMS: parseInt(process.env.DB_SOCKET_TIMEOUT || '45000'),
    serverSelectionTimeoutMS: parseInt(process.env.DB_SERVER_SELECTION_TIMEOUT || '5000'),
    heartbeatFrequencyMS: parseInt(process.env.DB_HEARTBEAT_FREQUENCY || '10000'),

    // Read preference - primary for consistency
    readPreference: 'primary' as const,

    // Write concern
    w: 'majority' as const,

    // Connection options
    retryWrites: true,
    retryReads: true,

    // Compression (if supported by MongoDB server)
    compressors: ['zlib'] as ('none' | 'snappy' | 'zlib' | 'zstd')[],

    // Auto-index (disable in production for performance)
    autoIndex: process.env.NODE_ENV !== 'production',
};

/**
 * Connect to MongoDB with optimized settings
 */
export async function connectDatabase(mongoUri: string): Promise<void> {
    try {
        // Set Mongoose options
        mongoose.set('strictQuery', true);

        // Connection options
        const options: mongoose.ConnectOptions = {
            maxPoolSize: databaseConfig.maxPoolSize,
            minPoolSize: databaseConfig.minPoolSize,
            socketTimeoutMS: databaseConfig.socketTimeoutMS,
            serverSelectionTimeoutMS: databaseConfig.serverSelectionTimeoutMS,
            heartbeatFrequencyMS: databaseConfig.heartbeatFrequencyMS,
            retryWrites: databaseConfig.retryWrites,
            retryReads: databaseConfig.retryReads,
            compressors: databaseConfig.compressors,
            autoIndex: databaseConfig.autoIndex,
        };

        await mongoose.connect(mongoUri, options);

        console.log('✅ MongoDB connected successfully');
        console.log(`   Pool Size: ${databaseConfig.minPoolSize}-${databaseConfig.maxPoolSize} connections`);
        console.log(`   Auto-indexing: ${databaseConfig.autoIndex ? 'ENABLED' : 'DISABLED'}`);

        // Monitor connection events
        mongoose.connection.on('error', (err) => {
            console.error('❌ MongoDB connection error:', err);
        });

        mongoose.connection.on('disconnected', () => {
            console.warn('⚠️  MongoDB disconnected');
        });

        mongoose.connection.on('reconnected', () => {
            console.log('✅ MongoDB reconnected');
        });

    } catch (error) {
        console.error('❌ MongoDB connection failed:', error);
        throw error;
    }
}
