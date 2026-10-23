import mongoose, { Schema, Types } from 'mongoose';

/** SMS sent to a clinic's patients in one calendar month (Addis time), counted against its plan. */
export interface ISmsUsage {
    providerId: Types.ObjectId;
    month: string; // YYYY-MM
    count: number;
}

const SmsUsageSchema = new Schema<ISmsUsage>({
    providerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    month: { type: String, required: true },
    count: { type: Number, default: 0 },
}, { timestamps: true });

SmsUsageSchema.index({ providerId: 1, month: 1 }, { unique: true });

export default mongoose.model<ISmsUsage>('SmsUsage', SmsUsageSchema);
