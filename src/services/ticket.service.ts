import { Types } from 'mongoose';
import TicketCounter from '../models/TicketCounter.js';
import Service from '../models/Service.js';
import Appointment from '../models/Appointment.js';

// Numbers restart at 1 every day: short numbers are what people can read on
// a TV, hear called and remember.
const FIRST_NUMBER = 1;

/**
 * Next ticket number for a business on a day: 1, 2, 3, ... shared by all its
 * services. Atomic, so simultaneous bookings never get the same number.
 */
export const nextTicketNumber = async (providerId: Types.ObjectId | string, day: string): Promise<number> => {
    const filter = { providerId: new Types.ObjectId(String(providerId)), day };

    // A day that already has bookings from before this counter existed (the old
    // per-service numbering) continues after its highest number, so no number
    // is handed out twice and nobody new is placed ahead of an earlier booking.
    let first = FIRST_NUMBER;
    if (!(await TicketCounter.exists(filter))) {
        const serviceIds = (await Service.find({ providerUserId: filter.providerId }).select('_id').lean()).map(sv => sv._id);
        const dayStart = new Date(`${day}T00:00:00.000+03:00`).toISOString();
        const dayEnd = new Date(`${day}T23:59:59.999+03:00`).toISOString();
        const highest = await Appointment.findOne({ serviceId: { $in: serviceIds }, appointmentDate: { $gte: dayStart, $lte: dayEnd } })
            .sort({ queueNumber: -1 }).select('queueNumber').lean();
        if (highest?.queueNumber) first = highest.queueNumber + 1;
    }

    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const doc = await TicketCounter.collection.findOneAndUpdate(
                filter,
                [{
                    $set: {
                        last: { $cond: [{ $eq: [{ $ifNull: ['$last', null] }, null] }, first, { $add: ['$last', 1] }] },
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
