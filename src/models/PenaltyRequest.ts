import { Schema, model, Document, Types } from 'mongoose';

export interface IPenaltyRequest extends Document {
    userId: Types.ObjectId;
    appointmentId: Types.ObjectId;
    type: 'NO_SHOW' | 'LATE_CANCEL';
    amount: number;
    platformShare: number;
    providerShare: number;
    status: 'PENDING' | 'APPROVED' | 'DECLINED';
    reviewedBy?: Types.ObjectId;
    reviewedAt?: Date;
    createdAt: Date;
}

const PenaltyRequestSchema = new Schema<IPenaltyRequest>({
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment', required: true },
    type: { type: String, enum: ['NO_SHOW', 'LATE_CANCEL'], required: true },
    amount: { type: Number, required: true },
    platformShare: { type: Number, required: true },
    providerShare: { type: Number, required: true },
    status: { type: String, enum: ['PENDING', 'APPROVED', 'DECLINED'], default: 'PENDING' },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    createdAt: { type: Date, default: Date.now }
});

// Indexes for performance optimization
PenaltyRequestSchema.index({ status: 1, createdAt: -1 });
PenaltyRequestSchema.index({ userId: 1, createdAt: -1 });
PenaltyRequestSchema.index({ appointmentId: 1 });
PenaltyRequestSchema.index({ status: 1, userId: 1 });
PenaltyRequestSchema.index({ type: 1, status: 1 });

export default model<IPenaltyRequest>('PenaltyRequest', PenaltyRequestSchema);
