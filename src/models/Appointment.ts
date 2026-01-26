import { Schema, model, Document, Types } from 'mongoose';

export interface IAppointment extends Document {
    userId: Types.ObjectId;
    serviceId: Types.ObjectId;
    appointmentDate: string;
    queueNumber: number;
    status: 'WAITING' | 'SERVING' | 'COMPLETED' | 'MISSED' | 'CANCELLED' | 'MISSED_TIMEOUT' | 'MISSED_EXPIRED';
    providerName?: string;
    subCity?: string;
    woreda?: string;
    slotInterval?: number;
    heldAmount?: number;
    paymentStatus?: 'NONE' | 'HELD' | 'CHARGED' | 'RELEASED';
    bookingFee?: number;
    bookingFeeStatus?: 'NONE' | 'PENDING' | 'PAID' | 'DECLINED';
    penaltyType?: 'NO_SHOW' | 'LATE_CANCEL';
    providerShare?: number;
    platformShare?: number;
    payoutStatus?: 'PENDING' | 'PAID';
    platformWithdrawalStatus?: 'PENDING' | 'PAID';
    assignedDeskNumber?: number;
    cancellationReason?: string;
    cancelledByRole?: 'CUSTOMER' | 'PROVIDER' | 'ADMIN' | 'SYSTEM';
    cancelledAt?: Date;
    createdAt: Date;
}

const AppointmentSchema = new Schema<IAppointment>({
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    serviceId: { type: Schema.Types.ObjectId, ref: 'Service' },
    appointmentDate: String,
    queueNumber: Number,
    status: { type: String, enum: ['WAITING','SERVING','COMPLETED','MISSED','CANCELLED','MISSED_TIMEOUT','MISSED_EXPIRED'], default:'WAITING' },
    providerName: String,
    subCity: String,
    woreda: String,
    slotInterval: Number,
    heldAmount: { type: Number, default: 0 },
    paymentStatus: { type: String, enum: ['NONE','HELD','CHARGED','RELEASED'], default: 'NONE' },
    bookingFee: { type: Number, default: 0 },
    bookingFeeStatus: { type: String, enum: ['NONE', 'PENDING', 'PAID', 'DECLINED'], default: 'PAID' },
    penaltyType: { type: String, enum: ['NO_SHOW', 'LATE_CANCEL'] },
    providerShare: { type: Number, default: 0 },
    platformShare: { type: Number, default: 0 },
    payoutStatus: { type: String, enum: ['PENDING', 'PAID'], default: 'PENDING' },
    platformWithdrawalStatus: { type: String, enum: ['PENDING', 'PAID'], default: 'PENDING' },
    assignedDeskNumber: { type: Number },
    cancellationReason: { type: String },
    cancelledByRole: { type: String, enum: ['CUSTOMER', 'PROVIDER', 'ADMIN', 'SYSTEM'] },
    cancelledAt: { type: Date },
    createdAt: { type: Date, default: Date.now }
});

AppointmentSchema.index({ serviceId: 1, status: 1, appointmentDate: 1 });
AppointmentSchema.index({ userId: 1, appointmentDate: 1 });
AppointmentSchema.index({ status: 1, appointmentDate: 1 });
// Additional performance index for appointment queries
AppointmentSchema.index({ userId: 1, serviceId: 1, status: 1 });
AppointmentSchema.index({ serviceId: 1, appointmentDate: 1, status: 1 });

export default model<IAppointment>('Appointment', AppointmentSchema);
