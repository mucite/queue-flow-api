import { Schema, model, Document, Types } from 'mongoose';

interface IAppointment extends Document {
    userId: Types.ObjectId;
    serviceId: Types.ObjectId;
    appointmentDate: string;
    appointmentTime?: string;
    queueNumber: number;
    status: 'WAITING' | 'SERVING' | 'COMPLETED' | 'MISSED' | 'CANCELLED' | 'MISSED_TIMEOUT' | 'MISSED_EXPIRED' | 'SCHEDULED';
    bookingType?: 'WALK_IN' | 'APPOINTMENT';
    providerName?: string;
    subCity?: string;
    woreda?: string;
    slotInterval?: number;
    assignedDeskNumber?: number;
    // When staff called the number, and when they confirmed the customer came
    // up. The queue screen turns a call red while it has no arrivedAt.
    calledAt?: Date;
    arrivedAt?: Date;
    // Stepped away mid-visit (e.g. sent for a blood test) and coming back.
    // Still WAITING, but out of the line: not called next, not timed out.
    onHoldSince?: Date;
    // Back in the line after being sent back, returning from a test or an
    // undone no-show. Calls before this don't count as passing them over.
    rejoinedAt?: Date;
    cancellationReason?: string;
    cancelledByRole?: 'CUSTOMER' | 'PROVIDER' | 'ADMIN' | 'SYSTEM' | 'STAFF';
    cancelledAt?: Date;

    assistedByStaff?: Types.ObjectId;
    needsAssistance?: boolean;
    noShowRecorded?: boolean;

    // Scam prevention — ID binds the appointment to one person
    idType?: 'FAYDA' | 'KEBELE' | 'PASSPORT' | 'DRIVER_LICENSE';
    idNumber?: string;
    idHolderName?: string;

    // Clinic workflow. A family member often books on one phone for a parent
    // or child, so the person being seen can differ from the account holder.
    patientName?: string;
    // The clinic's own card / medical record number, carried to the next
    // visit at the same business so the card room can pull the file.
    cardNumber?: string;
    // Seen before the regular line: elderly, pregnant, disability, emergency.
    priority?: 'ELDERLY' | 'PREGNANT' | 'DISABILITY' | 'EMERGENCY';
    // Sent on from one service to another (triage -> doctor -> lab ->
    // pharmacy). The ticket number stays the same for the whole visit.
    transfers?: { from: Types.ObjectId; to: Types.ObjectId; at: Date; by?: Types.ObjectId }[];
    // Booked by the doctor during a visit ("come back in a week"): the visit it follows
    followUpOf?: Types.ObjectId;
    // The evening-before reminder, sent once, and how it went out
    followUpReminderAt?: Date;
    followUpReminderChannel?: 'TELEGRAM' | 'SMS';

    sms2HourReminderSent?: boolean;
    smartSmsSent?: boolean;
    /** How the "turn is near" notice went: Telegram is free, SMS counts toward the plan's cap. */
    smartSmsChannel?: 'TELEGRAM' | 'SMS';
    estimatedTravelMinutes?: number;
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
    assignedDeskNumber: { type: Number },
    calledAt: { type: Date },
    arrivedAt: { type: Date },
    onHoldSince: { type: Date },
    rejoinedAt: { type: Date },
    cancellationReason: { type: String },
    cancelledByRole: { type: String, enum: ['CUSTOMER', 'PROVIDER', 'ADMIN', 'SYSTEM', 'STAFF'] },
    cancelledAt: { type: Date },

    assistedByStaff: { type: Schema.Types.ObjectId, ref: 'User' },
    needsAssistance: { type: Boolean, default: false },
    noShowRecorded: { type: Boolean, default: false },

    idType: { type: String, enum: ['FAYDA', 'KEBELE', 'PASSPORT', 'DRIVER_LICENSE'] },
    idNumber: { type: String },
    idHolderName: { type: String },

    patientName: { type: String, trim: true, maxlength: 80 },
    cardNumber: { type: String, trim: true, maxlength: 40 },
    priority: { type: String, enum: ['ELDERLY', 'PREGNANT', 'DISABILITY', 'EMERGENCY'] },
    transfers: [{
        _id: false,
        from: { type: Schema.Types.ObjectId, ref: 'Service' },
        to: { type: Schema.Types.ObjectId, ref: 'Service' },
        at: { type: Date },
        by: { type: Schema.Types.ObjectId, ref: 'User' },
    }],
    followUpOf: { type: Schema.Types.ObjectId, ref: 'Appointment' },
    followUpReminderAt: { type: Date },
    followUpReminderChannel: { type: String, enum: ['TELEGRAM', 'SMS'] },

    sms2HourReminderSent: { type: Boolean, default: false },
    smartSmsSent: { type: Boolean, default: false },
    smartSmsChannel: { type: String, enum: ['TELEGRAM', 'SMS'] },
    estimatedTravelMinutes: { type: Number, default: 15 },
    createdAt: { type: Date, default: Date.now }
});

// Appointments are the highest-write collection here — every booking, serve,
// complete and miss updates a document, and each index is maintained on every
// one of those writes. Four of the previous eleven were strict prefixes of
// another index and carried no query benefit, since MongoDB can serve a query
// from any leading prefix of a compound index:
//   { serviceId, status }               prefix of { serviceId, status, appointmentDate }
//   { serviceId, appointmentDate }      prefix of { serviceId, appointmentDate, status }
//   { userId, appointmentDate }         prefix of { userId, appointmentDate, status }
//   { status, appointmentDate }         prefix of { status, appointmentDate, noShowRecorded }
// NOTE: removing these declarations stops them being recreated, but does not
// drop them from an existing database — Mongoose only ever creates indexes.
// Dropping the four already in production needs a separate migration.
AppointmentSchema.index({ serviceId: 1, status: 1, appointmentDate: 1 });
AppointmentSchema.index({ serviceId: 1, appointmentDate: 1, status: 1 });
AppointmentSchema.index({ userId: 1, appointmentDate: 1, status: 1 });
AppointmentSchema.index({ userId: 1, serviceId: 1, status: 1 });
AppointmentSchema.index({ userId: 1, status: 1 });
AppointmentSchema.index({ status: 1, appointmentDate: 1, noShowRecorded: 1 });
AppointmentSchema.index({ status: 1, sms2HourReminderSent: 1, appointmentDate: 1 });

export default model<IAppointment>('Appointment', AppointmentSchema);