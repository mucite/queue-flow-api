import { Schema, model, Document, Types } from 'mongoose';

export interface IProviderSubscription extends Document {
    providerId: Types.ObjectId;  // Changed from serviceId to providerId
    period: string;              // Current billing period (YYYY-MM)
    tier: 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE';  // Subscription tier (updated from FREE/STANDARD/PRO)
    amount: number;              // Current price: 1500 for STARTER, 2500 for PROFESSIONAL, custom for ENTERPRISE
    paidAmount?: number;         // Amount actually paid for this period (locked after payment, protects from price changes)
    status: 'ACTIVE' | 'PENDING' | 'CANCELLED' | 'EXPIRED';
    paymentId?: Types.ObjectId;  // Links to SubscriptionPayment record
    txId?: string;               // Chapa transaction reference
    paidAt?: Date;               // When payment was completed
    expiresAt?: Date;            // When subscription expires (for paid tiers)
    autoRenew: boolean;          // Whether to auto-generate next month invoice
    scheduledDowngradeTo?: 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE';  // Tier to downgrade to when current period ends
    createdAt: Date;
    updatedAt: Date;
}

const ProviderSubscriptionSchema = new Schema<IProviderSubscription>({
    providerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    period: { type: String, required: true },
    tier: { type: String, enum: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'], default: 'STARTER' },
    amount: { type: Number, required: true, default: 1500 },
    paidAmount: { type: Number },  // Amount actually paid for this period (locked after payment)
    status: { type: String, enum: ['ACTIVE', 'PENDING', 'CANCELLED', 'EXPIRED'], default: 'ACTIVE' },
    paymentId: { type: Schema.Types.ObjectId, ref: 'SubscriptionPayment' },
    txId: { type: String },
    paidAt: { type: Date },
    expiresAt: { type: Date },
    autoRenew: { type: Boolean, default: false }, // Chapa requires manual payment per transaction
    scheduledDowngradeTo: { type: String, enum: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'] },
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
    // All tiers require payment now (no FREE tier)
    return this.status === 'ACTIVE' && (!this.expiresAt || this.expiresAt > new Date());
};

ProviderSubscriptionSchema.methods.isExpired = function(): boolean {
    return this.expiresAt && this.expiresAt < new Date();
};

export default model<IProviderSubscription>('ProviderSubscription', ProviderSubscriptionSchema);
