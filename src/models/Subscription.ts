import { Schema, model, Document, Types } from 'mongoose';
import type { TierKey } from '../config/tiers.js';

export type SubscriptionStatus = 'TRIALING' | 'ACTIVE' | 'PAST_DUE' | 'CANCELLED' | 'EXPIRED';

export interface ISubscription extends Document {
    providerId: Types.ObjectId;
    tier: TierKey;
    status: SubscriptionStatus;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    trialEndsAt?: Date;
    firstPaidAt?: Date;
    refundedAt?: Date;
    autoRenew: boolean;
    cancelAtPeriodEnd: boolean;
    scheduledTierChange?: TierKey;
    lastPaymentId?: Types.ObjectId;
    grantedBy?: Types.ObjectId;
    notes?: string;
    createdAt: Date;
    updatedAt: Date;
}

const SubscriptionSchema = new Schema<ISubscription>({
    providerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    tier: { type: String, enum: ['STARTER', 'GROWTH', 'PRO'], required: true },
    status: {
        type: String,
        enum: ['TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELLED', 'EXPIRED'],
        required: true,
        default: 'TRIALING'
    },
    currentPeriodStart: { type: Date, required: true },
    currentPeriodEnd: { type: Date, required: true },
    trialEndsAt: { type: Date },
    firstPaidAt: { type: Date },
    refundedAt: { type: Date },
    autoRenew: { type: Boolean, default: true },
    cancelAtPeriodEnd: { type: Boolean, default: false },
    scheduledTierChange: { type: String, enum: ['STARTER', 'GROWTH', 'PRO'] },
    lastPaymentId: { type: Schema.Types.ObjectId, ref: 'SubscriptionPayment' },
    grantedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    notes: { type: String },
}, { timestamps: true });

SubscriptionSchema.index({ status: 1, currentPeriodEnd: 1 });
SubscriptionSchema.index({ tier: 1, status: 1 });

export default model<ISubscription>('Subscription', SubscriptionSchema);