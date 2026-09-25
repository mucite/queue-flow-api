import { Schema, model, Types } from 'mongoose';

/**
 * One ticket counter per business per day. Every service of the business
 * draws from it, so a number is never repeated across services on the same
 * day and one TV screen can show them all without confusion.
 */
export interface ITicketCounter {
    providerId: Types.ObjectId;
    day: string; // YYYY-MM-DD in Addis Ababa
    last: number;
}

const TicketCounterSchema = new Schema<ITicketCounter>({
    providerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    day: { type: String, required: true },
    last: { type: Number, required: true },
}, { timestamps: true });

TicketCounterSchema.index({ providerId: 1, day: 1 }, { unique: true });
// Old days are never read again
TicketCounterSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 120 });

export default model<ITicketCounter>('TicketCounter', TicketCounterSchema);
