import { Schema, model, Document, Types } from 'mongoose';

export interface ITopUpRequest extends Document {
    userId: Types.ObjectId;
    amount: number;
    txId: string;
    status: 'PENDING' | 'APPROVED' | 'DECLINED';
    declineReason?: string;
    reviewedBy?: Types.ObjectId;
    reviewedAt?: Date;
    createdAt: Date;
}

const TopUpRequestSchema = new Schema<ITopUpRequest>({
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    amount: { type: Number, required: true },
    txId: { type: String, required: true, unique: true },
    status: { type: String, enum: ['PENDING', 'APPROVED', 'DECLINED'], default: 'PENDING' },
    declineReason: { type: String },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    createdAt: { type: Date, default: Date.now }
});

TopUpRequestSchema.index({ status: 1, createdAt: -1 });

export default model<ITopUpRequest>('TopUpRequest', TopUpRequestSchema);
