import { Schema, model, Document, Types } from 'mongoose';

export interface IPlatformWithdrawal extends Document {
    period: string;
    amount: number;
    paidBy: Types.ObjectId;
    paidAt: Date;
    createdAt: Date;
}

const PlatformWithdrawalSchema = new Schema<IPlatformWithdrawal>({
    period: { type: String, required: true },
    amount: { type: Number, required: true },
    paidBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    paidAt: { type: Date, default: Date.now },
    createdAt: { type: Date, default: Date.now }
});

PlatformWithdrawalSchema.index({ period: 1 });

export default model<IPlatformWithdrawal>('PlatformWithdrawal', PlatformWithdrawalSchema);
