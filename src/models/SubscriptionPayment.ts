import { Schema, model, Document, Types } from 'mongoose';
import type { TierKey } from '../config/tiers.js';

type SubscriptionPaymentStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'EXPIRED' | 'REFUNDED';

interface ISubscriptionPayment extends Document {
    providerId: Types.ObjectId;
    subscriptionId?: Types.ObjectId;
    tier: TierKey;
    months: number;
    /** Branches paid for, on Multi-Branch */
    branches?: number;
    amount: number;
    chapaReference: string;
    chapaCheckoutUrl?: string;
    status: SubscriptionPaymentStatus;
    paidAt?: Date;
    refundedAt?: Date;
    refundReference?: string;
    manualPayment?: boolean;
    manualNotes?: string;
    recordedBy?: Types.ObjectId;
    createdAt: Date;
    updatedAt: Date;
}

const SubscriptionPaymentSchema = new Schema<ISubscriptionPayment>({
    providerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    subscriptionId: { type: Schema.Types.ObjectId, ref: 'Subscription' },
    tier: { type: String, enum: ['STARTER', 'GROWTH', 'PRO', 'ENTERPRISE'], required: true },
    months: { type: Number, required: true, min: 1 },
    branches: { type: Number, min: 1 },
    amount: { type: Number, required: true, min: 0 },
    chapaReference: { type: String, required: true, unique: true },
    chapaCheckoutUrl: { type: String },
    status: {
        type: String,
        enum: ['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'EXPIRED', 'REFUNDED'],
        required: true,
        default: 'PENDING'
    },
    paidAt: { type: Date },
    refundedAt: { type: Date },
    refundReference: { type: String },
    manualPayment: { type: Boolean, default: false },
    manualNotes: { type: String },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

SubscriptionPaymentSchema.index({ providerId: 1, status: 1 });
SubscriptionPaymentSchema.index({ status: 1, createdAt: 1 });

export default model<ISubscriptionPayment>('SubscriptionPayment', SubscriptionPaymentSchema);