import { Schema, model, Document, Types } from 'mongoose';

export interface IAppointment extends Document {
    userId: Types.ObjectId;
    serviceId: Types.ObjectId;
    appointmentDate: string;
    appointmentTime?: string; // HH:MM format (e.g., "09:00")
    queueNumber: number;
    status: 'WAITING' | 'SERVING' | 'COMPLETED' | 'MISSED' | 'CANCELLED' | 'MISSED_TIMEOUT' | 'MISSED_EXPIRED' | 'SCHEDULED';
    bookingType?: 'WALK_IN' | 'APPOINTMENT';
    providerName?: string;
    subCity?: string;
    woreda?: string;
    slotInterval?: number;
    bookingFee?: number;
    bookingFeeStatus?: 'NONE' | 'PAID' | 'FAILED';
    paymentId?: Types.ObjectId;
    penaltyType?: 'NO_SHOW' | 'PROVIDER_NO_SHOW';
    providerNoShowProcessed?: boolean; // Guard flag: auto-cancel job sets this atomically
    providerShare?: number;
    platformShare?: number;
    payoutStatus?: 'PENDING' | 'PAID';
    platformWithdrawalStatus?: 'PENDING' | 'PAID';
    assignedDeskNumber?: number;
    cancellationReason?: string;
    cancelledByRole?: 'CUSTOMER' | 'PROVIDER' | 'ADMIN' | 'SYSTEM' | 'STAFF';
    cancelledAt?: Date;
    disputeStatus?: 'PENDING' | 'APPROVED_REFUND' | 'REJECTED';

    // Payment method tracking
    paymentMethod?: 'CHAPA' | 'WALK_IN_ASSISTED';
    assistedByStaff?: Types.ObjectId; // Staff who helped with walk-in booking
    onSiteBookingFeeCharged?: boolean; // +1 ETB add-on fee for on-site bookings

    // SMS tracking
    sms2HourReminderSent?: boolean; // Legacy: fixed 2-hour reminder
    smartSmsSent?: boolean; // New: smart queue-based SMS
    estimatedTravelMinutes?: number; // Customer's travel time to service location (for SMS timing)
    createdAt: Date;
}

const AppointmentSchema = new Schema<IAppointment>({
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    serviceId: { type: Schema.Types.ObjectId, ref: 'Service' },
    appointmentDate: String,
    appointmentTime: String,
    queueNumber: Number,
    status: { type: String, enum: ['WAITING','SERVING','COMPLETED','MISSED','CANCELLED','MISSED_TIMEOUT','MISSED_EXPIRED','SCHEDULED'], default:'WAITING' },
    bookingType: { type: String, enum: ['WALK_IN', 'APPOINTMENT'] },
    providerName: String,
    subCity: String,
    woreda: String,
    slotInterval: Number,
    bookingFee: { type: Number, default: 0 },
    bookingFeeStatus: { type: String, enum: ['NONE', 'PAID', 'FAILED'], default: 'PAID' },
    paymentId: { type: Schema.Types.ObjectId, ref: 'Payment' },
    penaltyType: { type: String, enum: ['NO_SHOW', 'PROVIDER_NO_SHOW'] },
    providerNoShowProcessed: { type: Boolean, default: false },
    providerShare: { type: Number, default: 0 },
    platformShare: { type: Number, default: 0 },
    payoutStatus: { type: String, enum: ['PENDING', 'PAID'], default: 'PENDING' },
    platformWithdrawalStatus: { type: String, enum: ['PENDING', 'PAID'], default: 'PENDING' },
    assignedDeskNumber: { type: Number },
    cancellationReason: { type: String },
    cancelledByRole: { type: String, enum: ['CUSTOMER', 'PROVIDER', 'ADMIN', 'SYSTEM', 'STAFF'] },
    cancelledAt: { type: Date },
    disputeStatus: { type: String, enum: ['PENDING', 'APPROVED_REFUND', 'REJECTED'] },

    // Payment method tracking
    paymentMethod: { type: String, enum: ['CHAPA', 'WALK_IN_ASSISTED'] },
    assistedByStaff: { type: Schema.Types.ObjectId, ref: 'User' },
    onSiteBookingFeeCharged: { type: Boolean, default: false }, // +1 ETB add-on fee for on-site bookings

    // SMS tracking
    sms2HourReminderSent: { type: Boolean, default: false },
    smartSmsSent: { type: Boolean, default: false },
    estimatedTravelMinutes: { type: Number, default: 15 }, // Default: 15 minutes (nearby)
    createdAt: { type: Date, default: Date.now }
});

AppointmentSchema.index({ serviceId: 1, status: 1, appointmentDate: 1 });
AppointmentSchema.index({ userId: 1, appointmentDate: 1 });
AppointmentSchema.index({ status: 1, appointmentDate: 1 });
// Additional performance index for appointment queries
AppointmentSchema.index({ userId: 1, serviceId: 1, status: 1 });
AppointmentSchema.index({ serviceId: 1, appointmentDate: 1, status: 1 });
// Index for upcoming appointments lookup (critical query pattern)
AppointmentSchema.index({ serviceId: 1, appointmentDate: 1 });
AppointmentSchema.index({ userId: 1, status: 1 });
// Index for timeout/reminder jobs
AppointmentSchema.index({ status: 1, sms2HourReminderSent: 1, appointmentDate: 1 });
// Compound index for user appointment queries (overlapping appointment checks)
AppointmentSchema.index({ userId: 1, appointmentDate: 1, status: 1 });
// Dedicated index for availability queries without date filter (getAvailability endpoint)
AppointmentSchema.index({ serviceId: 1, status: 1 });
// Compound index for provider no-show job query
AppointmentSchema.index({ status: 1, appointmentDate: 1, providerNoShowProcessed: 1 });

export default model<IAppointment>('Appointment', AppointmentSchema);
