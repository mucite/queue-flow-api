import { Schema, model, Document, Types } from 'mongoose';

export interface IProviderSubscription extends Document {
    serviceId: Types.ObjectId;
    period: string;
    amount: number;
    status: 'PENDING' | 'PAID' | 'DECLINED';
    paymentId?: Types.ObjectId;  // Links to SubscriptionPayment record
    txId?: string;  // Chapa transaction reference
    paidAt?: Date;
    freeTrial?: boolean;
    createdAt: Date;
}

const ProviderSubscriptionSchema = new Schema<IProviderSubscription>({
    serviceId: { type: Schema.Types.ObjectId, ref: 'Service', required: true },
    period: { type: String, required: true },
    amount: { type: Number, required: true },
    status: { type: String, enum: ['PENDING', 'PAID', 'DECLINED'], default: 'PENDING' },
    paymentId: { type: Schema.Types.ObjectId, ref: 'SubscriptionPayment' },
    txId: { type: String },  // Chapa transaction reference
    paidAt: { type: Date },
    freeTrial: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now }
});

ProviderSubscriptionSchema.index({ serviceId: 1, period: 1 }, { unique: true });
ProviderSubscriptionSchema.index({ period: 1, status: 1 });

export default model<IProviderSubscription>('ProviderSubscription', ProviderSubscriptionSchema);
