import { Schema, model, Document, Types } from 'mongoose';

export interface ICustomerBlock extends Document {
    providerId: Types.ObjectId;
    customerId: Types.ObjectId;
    blockedAt: Date;
    blockedUntil: Date;
    reason: 'NO_SHOW_THRESHOLD' | 'MANUAL';
    triggerCount?: number;
    liftedAt?: Date;
    liftedBy?: Types.ObjectId;
    liftReason?: string;
}

const CustomerBlockSchema = new Schema<ICustomerBlock>({
    providerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    blockedAt: { type: Date, default: Date.now },
    blockedUntil: { type: Date, required: true },
    reason: { type: String, enum: ['NO_SHOW_THRESHOLD', 'MANUAL'], required: true },
    triggerCount: { type: Number },
    liftedAt: { type: Date },
    liftedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    liftReason: { type: String },
});

CustomerBlockSchema.index({ providerId: 1, customerId: 1, liftedAt: 1, blockedUntil: 1 });
CustomerBlockSchema.index({ providerId: 1, blockedUntil: -1 });

export default model<ICustomerBlock>('CustomerBlock', CustomerBlockSchema);