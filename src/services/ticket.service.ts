import crypto from 'crypto';
import { Types } from 'mongoose';
import TicketCounter from '../models/TicketCounter.js';

// The day's first ticket is a random 5-digit number, leaving room for 10,000
// tickets before it would need a sixth digit.
const START_MIN = 10000;
const START_MAX = 89999;

/**
 * Next ticket number for a business on a day: 23456, 23457, ... shared by all
 * its services. Atomic, so simultaneous bookings never get the same number.
 */
export const nextTicketNumber = async (providerId: Types.ObjectId | string, day: string): Promise<number> => {
    const filter = { providerId: new Types.ObjectId(String(providerId)), day };
    for (let attempt = 0; attempt < 3; attempt++) {
        const start = START_MIN + crypto.randomInt(START_MAX - START_MIN + 1);
        try {
            const doc = await TicketCounter.collection.findOneAndUpdate(
                filter,
                [{
                    $set: {
                        last: { $cond: [{ $eq: [{ $ifNull: ['$last', null] }, null] }, start, { $add: ['$last', 1] }] },
                        createdAt: { $ifNull: ['$createdAt', '$$NOW'] },
                        updatedAt: '$$NOW',
                    },
                }],
                { upsert: true, returnDocument: 'after' }
            );
            if (doc && typeof doc.last === 'number') return doc.last;
        } catch (err: unknown) {
            // Two first bookings of the day raced to create the counter; the
            // loser retries and increments the one that now exists
            if ((err as { code?: number }).code !== 11000) throw err;
        }
    }
    throw new Error('Could not assign a ticket number');
};
