import { Schema, model, Document, Types } from 'mongoose';
import type { TierKey } from '../config/tiers.js';

export type SubscriptionStatus = 'ACTIVE' | 'PAST_DUE' | 'CANCELLED' | 'EXPIRED';

export interface ISubscription extends Document {
    providerId: Types.ObjectId;
    tier: TierKey;
    status: SubscriptionStatus;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    firstPaidAt?: Date;
    refundedAt?: Date;
    // A cheaper plan paid for while the current one runs; it starts when the
    // current period ends (see applyDueNextTerm)
    /** Branches paid for, on a plan that sells extra ones (Multi-Branch). */
    branches?: number;
    nextTier?: TierKey;
    nextBranches?: number;
    nextMonths?: number;
    nextPaymentId?: Types.ObjectId;
    lastPaymentId?: Types.ObjectId;
    grantedBy?: Types.ObjectId;
    notes?: string;
    createdAt: Date;
    updatedAt: Date;
}

const SubscriptionSchema = new Schema<ISubscription>({
    providerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    tier: { type: String, enum: ['STARTER', 'GROWTH', 'PRO', 'ENTERPRISE'], required: true },
    status: {
        type: String,
        enum: ['ACTIVE', 'PAST_DUE', 'CANCELLED', 'EXPIRED'],
        required: true,
        default: 'ACTIVE'
    },
    currentPeriodStart: { type: Date, required: true },
    currentPeriodEnd: { type: Date, required: true },
    firstPaidAt: { type: Date },
    refundedAt: { type: Date },
    branches: { type: Number, min: 1 },
    nextTier: { type: String, enum: ['STARTER', 'GROWTH', 'PRO', 'ENTERPRISE'] },
    nextBranches: { type: Number, min: 1 },
    nextMonths: { type: Number, min: 1 },
    nextPaymentId: { type: Schema.Types.ObjectId, ref: 'SubscriptionPayment' },
    lastPaymentId: { type: Schema.Types.ObjectId, ref: 'SubscriptionPayment' },
    grantedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    notes: { type: String },
}, { timestamps: true });

SubscriptionSchema.index({ status: 1, currentPeriodEnd: 1 });
SubscriptionSchema.index({ tier: 1, status: 1 });
SubscriptionSchema.index({ nextTier: 1, currentPeriodEnd: 1 });

export default model<ISubscription>('Subscription', SubscriptionSchema);