import { Schema, model, Document, Types } from 'mongoose';

export interface IWalletTransaction extends Document {
    userId: Types.ObjectId;
    appointmentId?: Types.ObjectId;
    type: 'TOP_UP' | 'HOLD' | 'RELEASE' | 'CHARGE' | 'BOOKING_FEE' | 'REFUND';
    reason?: string;
    description?: string;
    amount: number;
    createdAt: Date;
}

const WalletTransactionSchema = new Schema<IWalletTransaction>({
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment' },
    type: { type: String, enum: ['TOP_UP','HOLD','RELEASE','CHARGE','BOOKING_FEE','REFUND'], required: true },
    reason: { type: String },
    description: { type: String },
    amount: { type: Number, required: true },
    createdAt: { type: Date, default: Date.now }
});

// Performance indexes for wallet queries
WalletTransactionSchema.index({ userId: 1, createdAt: -1 });
WalletTransactionSchema.index({ type: 1, createdAt: -1 });

export default model<IWalletTransaction>('WalletTransaction', WalletTransactionSchema);
