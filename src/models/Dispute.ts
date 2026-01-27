import { Schema, model, Document, Types } from 'mongoose';

export interface IDispute extends Document {
    appointmentId: Types.ObjectId;
    userId: Types.ObjectId;
    type: 'NOT_SERVED' | 'TECHNICAL_ISSUE' | 'OTHER';
    reason: string;
    status: 'PENDING' | 'APPROVED_REFUND' | 'REJECTED';
    resolution?: string;
    resolvedBy?: Types.ObjectId;
    resolvedAt?: Date;
    createdAt: Date;
}

const DisputeSchema = new Schema<IDispute>({
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: {
        type: String,
        enum: ['NOT_SERVED', 'TECHNICAL_ISSUE', 'OTHER'],
        required: true
    },
    reason: { type: String, required: true },
    status: {
        type: String,
        enum: ['PENDING', 'APPROVED_REFUND', 'REJECTED'],
        default: 'PENDING'
    },
    resolution: { type: String },
    resolvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    resolvedAt: { type: Date },
    createdAt: { type: Date, default: Date.now }
});

DisputeSchema.index({ userId: 1, status: 1 });
DisputeSchema.index({ appointmentId: 1 });
DisputeSchema.index({ status: 1, createdAt: -1 });

export default model<IDispute>('Dispute', DisputeSchema);
