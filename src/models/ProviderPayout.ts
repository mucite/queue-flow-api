import { Schema, model, Document, Types } from 'mongoose';

export interface IProviderPayout extends Document {
    serviceId: Types.ObjectId;
    period: string;
    amount: number;
    appointmentCount: number;
    status: 'PAID';
    paidBy: Types.ObjectId;
    paidAt: Date;
    createdAt: Date;
}

const ProviderPayoutSchema = new Schema<IProviderPayout>({
    serviceId: { type: Schema.Types.ObjectId, ref: 'Service', required: true },
    period: { type: String, required: true },
    amount: { type: Number, required: true },
    appointmentCount: { type: Number, required: true },
    status: { type: String, enum: ['PAID'], default: 'PAID' },
    paidBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    paidAt: { type: Date, default: Date.now },
    createdAt: { type: Date, default: Date.now }
});

ProviderPayoutSchema.index({ serviceId: 1, period: 1 });

export default model<IProviderPayout>('ProviderPayout', ProviderPayoutSchema);
