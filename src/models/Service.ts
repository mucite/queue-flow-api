import { Schema, model, Document, Types } from 'mongoose';
import { DEFAULT_BOOKING_FEE } from '../config/env.js';

export interface IService extends Document {
    name: string;
    subCity: string;
    woreda: string;
    providerName?: string;
    slotInterval?: number;
    bookingFee?: number;
    deskCount?: number;
    status?: 'PENDING' | 'ACTIVE' | 'DECLINED';
    providerUserId?: Types.ObjectId;
    address?: string;
    buildingName?: string;
    publicSlug?: string;
    availableDays?: number[];
    startTime?: string;
    endTime?: string;
    deletedAt?: Date;
    deletedBy?: Types.ObjectId;
}

const ServiceSchema = new Schema<IService>({
    name: String,
    subCity: String,
    woreda: String,
    providerName: String,
    slotInterval: { type: Number, default: 30 },
    bookingFee: { type: Number, default: DEFAULT_BOOKING_FEE },
    deskCount: { type: Number, default: 1 },
    status: { type: String, enum: ['PENDING', 'ACTIVE', 'DECLINED'], default: 'PENDING' },
    providerUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    address: { type: String },
    buildingName: { type: String },
    publicSlug: { type: String, unique: true, sparse: true },
    availableDays: { type: [Number], default: [1, 2, 3, 4, 5, 6] },
    startTime: { type: String, default: '08:00' },
    endTime: { type: String, default: '17:00' },
    deletedAt: { type: Date },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User' }
});

ServiceSchema.index({ providerUserId: 1, deletedAt: 1 });
ServiceSchema.index({ status: 1, subCity: 1, woreda: 1, deletedAt: 1 });
ServiceSchema.index({ name: 1, providerName: 1 });
ServiceSchema.index({ deletedAt: 1 });
// Text index for search functionality
ServiceSchema.index({
    name: 'text',
    providerName: 'text',
    subCity: 'text',
    woreda: 'text',
    address: 'text',
    buildingName: 'text'
});

export default model<IService>('Service', ServiceSchema);
