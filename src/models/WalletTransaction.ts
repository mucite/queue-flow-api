import { Schema, model, Document, Types } from 'mongoose';

export interface IWalletTransaction extends Document {
    userId: Types.ObjectId;
    appointmentId?: Types.ObjectId;
    type: 'PAYMENT' | 'REFUND' | 'DEBT' | 'DEBT_PAYMENT' | 'DEBT_FORGIVENESS';
    reason?: string;
    description?: string;
    amount: number;
    debtAmount?: number;
    chapaReference?: string;
    forgivenBy?: Types.ObjectId;
    createdAt: Date;
}

const WalletTransactionSchema = new Schema<IWalletTransaction>({
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment' },
    type: { type: String, enum: ['PAYMENT','REFUND','DEBT','DEBT_PAYMENT','DEBT_FORGIVENESS'], required: true },
    reason: { type: String },
    description: { type: String },
    amount: { type: Number, required: true },
    debtAmount: { type: Number },
    chapaReference: { type: String },
    forgivenBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdAt: { type: Date, default: Date.now }
});

// Performance indexes for wallet queries
WalletTransactionSchema.index({ userId: 1, createdAt: -1 });
WalletTransactionSchema.index({ type: 1, createdAt: -1 });
WalletTransactionSchema.index({ userId: 1, type: 1, createdAt: -1 }); // Compound index for filtered queries

export default model<IWalletTransaction>('WalletTransaction', WalletTransactionSchema);
