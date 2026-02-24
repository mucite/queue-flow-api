import { Schema, model, Document, Types } from 'mongoose';

export interface IPayment extends Document {
    userId: Types.ObjectId;
    appointmentData: {
        serviceId: Types.ObjectId;
        appointmentDate: string;
        providerName?: string;
        subCity?: string;
        woreda?: string;
        slotInterval?: number;
        estimatedTravelMinutes?: number;
    };
    totalAmount: number;
    debtAmount: number;
    bookingFee: number;
    chapaReference: string;
    chapaCheckoutUrl?: string;
    status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'EXPIRED' | 'REFUNDED' | 'PARTIALLY_REFUNDED';
    appointmentId?: Types.ObjectId;
    reservedUntil?: Date;  // Slot reservation expiry (5 min lock)
    lastChapaCheckAt?: Date; // Throttle: last time we hit Chapa API
    completedAt?: Date;
    refundedAt?: Date;
    refundReference?: string;
    createdAt: Date;
}

const PaymentSchema = new Schema<IPayment>({
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    appointmentData: {
        serviceId: { type: Schema.Types.ObjectId, ref: 'Service', required: true },
        appointmentDate: { type: String, required: true },
        providerName: { type: String },
        subCity: { type: String },
        woreda: { type: String },
        slotInterval: { type: Number },
        estimatedTravelMinutes: { type: Number }
    },
    totalAmount: { type: Number, required: true },
    debtAmount: { type: Number, default: 0 },
    bookingFee: { type: Number, required: true },
    chapaReference: { type: String, required: true, unique: true },
    chapaCheckoutUrl: { type: String },
    status: { type: String, enum: ['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'EXPIRED', 'REFUNDED', 'PARTIALLY_REFUNDED'], default: 'PENDING' },
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment' },
    reservedUntil: { type: Date },  // Slot reservation expiry
    lastChapaCheckAt: { type: Date },
    completedAt: { type: Date },
    refundedAt: { type: Date },
    refundReference: { type: String },
    createdAt: { type: Date, default: Date.now }
});

// Performance indexes
PaymentSchema.index({ userId: 1, status: 1 });
PaymentSchema.index({ status: 1, createdAt: 1 });
PaymentSchema.index({ 'appointmentData.serviceId': 1, status: 1, reservedUntil: 1 });
// Compound index for capacity check queries (critical for booking flow)
PaymentSchema.index({
    'appointmentData.serviceId': 1,
    'appointmentData.appointmentDate': 1,
    status: 1,
    reservedUntil: 1
});

export default model<IPayment>('Payment', PaymentSchema);