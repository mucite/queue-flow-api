import { Schema, model, Document, Types } from 'mongoose';

export interface IProviderSubscription extends Document {
    providerId: Types.ObjectId;  // Changed from serviceId to providerId
    period: string;              // Current billing period (YYYY-MM)
    tier: 'FREE' | 'STANDARD' | 'PRO';  // Subscription tier
    amount: number;              // 0 for FREE, 1000 for STANDARD, 2000 for PRO
    status: 'ACTIVE' | 'PENDING' | 'CANCELLED' | 'EXPIRED';
    paymentId?: Types.ObjectId;  // Links to SubscriptionPayment record
    txId?: string;               // Chapa transaction reference
    paidAt?: Date;               // When payment was completed
    expiresAt?: Date;            // When subscription expires (for paid tiers)
    autoRenew: boolean;          // Whether to auto-generate next month invoice
    scheduledDowngradeTo?: 'FREE' | 'STANDARD' | 'PRO';  // Tier to downgrade to when current period ends
    createdAt: Date;
    updatedAt: Date;
}

const ProviderSubscriptionSchema = new Schema<IProviderSubscription>({
    providerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    period: { type: String, required: true },
    tier: { type: String, enum: ['FREE', 'STANDARD', 'PRO'], default: 'FREE' },
    amount: { type: Number, required: true, default: 0 },
    status: { type: String, enum: ['ACTIVE', 'PENDING', 'CANCELLED', 'EXPIRED'], default: 'ACTIVE' },
    paymentId: { type: Schema.Types.ObjectId, ref: 'SubscriptionPayment' },
    txId: { type: String },
    paidAt: { type: Date },
    expiresAt: { type: Date },
    autoRenew: { type: Boolean, default: true },
    scheduledDowngradeTo: { type: String, enum: ['FREE', 'STANDARD', 'PRO'] },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
});

// Indexes
ProviderSubscriptionSchema.index({ providerId: 1, period: 1 }, { unique: true });
ProviderSubscriptionSchema.index({ providerId: 1, status: 1 });
ProviderSubscriptionSchema.index({ period: 1, status: 1 });
ProviderSubscriptionSchema.index({ expiresAt: 1 });

// Update timestamp on save
ProviderSubscriptionSchema.pre('save', function() {
    this.updatedAt = new Date();
});

// Helper methods
ProviderSubscriptionSchema.methods.isActive = function(): boolean {
    if (this.tier === 'FREE') return this.status === 'ACTIVE';
    if (this.tier === 'STANDARD' || this.tier === 'PRO') {
        return this.status === 'ACTIVE' && (!this.expiresAt || this.expiresAt > new Date());
    }
    return false;
};

ProviderSubscriptionSchema.methods.isExpired = function(): boolean {
    if (this.tier === 'FREE') return false;
    return this.expiresAt && this.expiresAt < new Date();
};

export default model<IProviderSubscription>('ProviderSubscription', ProviderSubscriptionSchema);
