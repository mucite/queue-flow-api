import { Schema, model, Document, Types } from 'mongoose';

export interface IProviderSubscription extends Document {
    serviceId: Types.ObjectId;
    period: string;
    amount: number;
    status: 'PENDING' | 'PAID' | 'DECLINED';
    txId?: string;
    paymentMethod?: 'TELEBIRR' | 'BANK' | 'CASH';
    paymentSubmittedAt?: Date;
    paidBy?: Types.ObjectId;
    paidAt?: Date;
    freeTrial?: boolean;
    declineReason?: string;
    declinedAt?: Date;
    declinedBy?: Types.ObjectId;
    createdAt: Date;
}

const ProviderSubscriptionSchema = new Schema<IProviderSubscription>({
    serviceId: { type: Schema.Types.ObjectId, ref: 'Service', required: true },
    period: { type: String, required: true },
    amount: { type: Number, required: true },
    status: { type: String, enum: ['PENDING', 'PAID', 'DECLINED'], default: 'PENDING' },
    txId: { type: String },
    paymentMethod: { type: String, enum: ['TELEBIRR', 'BANK', 'CASH'] },
    paymentSubmittedAt: { type: Date },
    paidBy: { type: Schema.Types.ObjectId, ref: 'User' },
    paidAt: { type: Date },
    freeTrial: { type: Boolean, default: false },
    declineReason: { type: String },
    declinedAt: { type: Date },
    declinedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdAt: { type: Date, default: Date.now }
});

ProviderSubscriptionSchema.index({ serviceId: 1, period: 1 }, { unique: true });
ProviderSubscriptionSchema.index({ period: 1, status: 1 });

export default model<IProviderSubscription>('ProviderSubscription', ProviderSubscriptionSchema);
