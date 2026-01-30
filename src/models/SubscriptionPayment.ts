import { Schema, model, Document, Types } from 'mongoose';

export interface ISubscriptionPayment extends Document {
    userId: Types.ObjectId;  // Provider user ID
    subscriptionId: Types.ObjectId;  // ProviderSubscription ID
    serviceId?: Types.ObjectId;  // Legacy field, no longer used
    period: string;  // e.g., "2025-01"
    amount: number;
    chapaReference: string;  // tx_ref from Chapa
    status: 'PENDING' | 'COMPLETED' | 'FAILED' | 'EXPIRED';
    chapaResponse?: any;
    completedAt?: Date;
    failedAt?: Date;
    expiresAt: Date;
    createdAt: Date;
}

const SubscriptionPaymentSchema = new Schema<ISubscriptionPayment>({
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    subscriptionId: { type: Schema.Types.ObjectId, ref: 'ProviderSubscription', required: true },
    serviceId: { type: Schema.Types.ObjectId, ref: 'Service' },  // Legacy field, optional
    period: { type: String, required: true },
    amount: { type: Number, required: true },
    chapaReference: { type: String, required: true, unique: true },
    status: { type: String, enum: ['PENDING', 'COMPLETED', 'FAILED', 'EXPIRED'], default: 'PENDING' },
    chapaResponse: { type: Schema.Types.Mixed },
    completedAt: { type: Date },
    failedAt: { type: Date },
    expiresAt: { type: Date, required: true },
    createdAt: { type: Date, default: Date.now }
});

SubscriptionPaymentSchema.index({ userId: 1, status: 1 });
SubscriptionPaymentSchema.index({ subscriptionId: 1 });
// chapaReference index created by unique: true in field definition
SubscriptionPaymentSchema.index({ expiresAt: 1 });

export default model<ISubscriptionPayment>('SubscriptionPayment', SubscriptionPaymentSchema);