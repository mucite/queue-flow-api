import { Schema, model, Document, Types } from 'mongoose';

export interface IBookingFeeRequest extends Document {
    userId: Types.ObjectId;
    appointmentId: Types.ObjectId;
    amount: number;
    status: 'PENDING' | 'APPROVED' | 'DECLINED';
    reviewedBy?: Types.ObjectId;
    reviewedAt?: Date;
    createdAt: Date;
}

const BookingFeeRequestSchema = new Schema<IBookingFeeRequest>({
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment', required: true },
    amount: { type: Number, required: true },
    status: { type: String, enum: ['PENDING', 'APPROVED', 'DECLINED'], default: 'PENDING' },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    createdAt: { type: Date, default: Date.now }
});

// Indexes for performance optimization
BookingFeeRequestSchema.index({ status: 1, createdAt: -1 });
BookingFeeRequestSchema.index({ userId: 1, createdAt: -1 });
BookingFeeRequestSchema.index({ appointmentId: 1 });
BookingFeeRequestSchema.index({ status: 1, userId: 1 });

export default model<IBookingFeeRequest>('BookingFeeRequest', BookingFeeRequestSchema);
