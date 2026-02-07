import { Query } from 'mongoose';

/**
 * Query Optimization Utilities
 *
 * PERFORMANCE IMPROVEMENTS:
 * - .lean() = 5-10x faster (returns plain JS objects instead of Mongoose documents)
 * - .select() = reduces data transfer and parsing time
 * - .hint() = forces MongoDB to use specific indexes
 */

export class QueryOptimizer {
    /**
     * Optimize read-only queries
     * Use this for GET requests where you don't need Mongoose document methods
     */
    static optimizeRead<T>(query: Query<T, any>, fields?: string): Query<any, any> {
        let optimized: any = query.lean(); // 5-10x faster for read operations

        if (fields) {
            optimized = optimized.select(fields);
        }

        return optimized;
    }

    /**
     * Optimize list queries with pagination
     */
    static optimizeList<T>(
        query: Query<T[], any>,
        page: number = 1,
        limit: number = 20,
        fields?: string
    ): Query<any[], any> {
        const skip = (page - 1) * limit;

        let optimized: any = query
            .lean() // Use lean for lists
            .skip(skip)
            .limit(limit);

        if (fields) {
            optimized = optimized.select(fields);
        }

        return optimized;
    }

    /**
     * Force use of a specific index
     * Use when MongoDB query planner chooses the wrong index
     */
    static forceIndex<T>(query: Query<T, any>, index: Record<string, 1 | -1>): Query<any, any> {
        const result: any = query.hint(index);
        return result;
    }

    /**
     * Optimize count queries
     * Use countDocuments() for accurate counts, estimatedDocumentCount() for speed
     */
    static async fastCount(model: any, filter: any = {}): Promise<number> {
        // If no filter, use estimated (very fast but approximate)
        if (Object.keys(filter).length === 0) {
            return model.estimatedDocumentCount();
        }
        // With filter, use regular count
        return model.countDocuments(filter);
    }

    /**
     * Batch operations for bulk updates
     * Much faster than individual updates
     */
    static async bulkUpdate(model: any, updates: Array<{ filter: any; update: any }>): Promise<void> {
        const bulkOps = updates.map(({ filter, update }) => ({
            updateOne: {
                filter,
                update
            }
        }));

        await model.bulkWrite(bulkOps);
    }
}

/**
 * Common field projections for different models
 * Reduces data transfer and parsing time
 */
export const projections = {
    user: {
        minimal: '_id firstName fatherName phone role',
        profile: '_id firstName fatherName grandfatherName phone email profilePicture role',
        provider: '_id businessName phone email address subCity woreda',
    },
    service: {
        minimal: '_id name category subCity woreda',
        list: '_id name category subCity woreda providerName address slotInterval deskCount bookingFee status publicSlug',
        detail: '-__v', // Everything except version key
    },
    appointment: {
        minimal: '_id serviceId userId slotTime status',
        list: '_id serviceId userId slotTime status bookingFee createdAt',
        detail: '-__v',
    }
};

/**
 * Index hints for common queries
 * Use when MongoDB doesn't choose optimal index
 */
export const indexHints = {
    // Service queries
    serviceByLocation: { subCity: 1, woreda: 1, status: 1 },
    serviceByCategory: { category: 1, status: 1 },
    serviceByProvider: { providerUserId: 1, deletedAt: 1 },

    // Appointment queries
    appointmentByUser: { userId: 1, slotTime: -1 },
    appointmentByService: { serviceId: 1, slotTime: 1 },
    appointmentByStatus: { status: 1, slotTime: 1 },

    // User queries
    userByPhone: { phone: 1 },
    userByRole: { role: 1, isActive: 1 },
};