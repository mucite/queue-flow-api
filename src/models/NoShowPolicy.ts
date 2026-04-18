import { Schema, model, Document, Types } from 'mongoose';

export interface INoShowPolicy extends Document {
    providerId: Types.ObjectId;
    graceMinutes: number;
    warnAtCount: number;
    blockAtCount: number;
    blockDurationDays: number;
    rollingWindowDays: number;
    sendSmsWarning: boolean;
    enabled: boolean;
    createdAt: Date;
    updatedAt: Date;
}

const NoShowPolicySchema = new Schema<INoShowPolicy>({
    providerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    graceMinutes: { type: Number, default: 15, min: 0, max: 120 },
    warnAtCount: { type: Number, default: 2, min: 1, max: 20 },
    blockAtCount: { type: Number, default: 3, min: 1, max: 50 },
    blockDurationDays: { type: Number, default: 30, min: 1, max: 365 },
    rollingWindowDays: { type: Number, default: 90, min: 1, max: 365 },
    sendSmsWarning: { type: Boolean, default: true },
    enabled: { type: Boolean, default: true },
}, { timestamps: true });

export default model<INoShowPolicy>('NoShowPolicy', NoShowPolicySchema);