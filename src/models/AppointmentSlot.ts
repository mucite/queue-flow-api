import { Schema, model, Document, Types } from 'mongoose';

export interface IAppointmentSlot extends Document {
    serviceId: Types.ObjectId;
    appointmentDate: string;
    capacity: number;
    bookedCount: number;
    lastQueueNumber: number;
    createdAt: Date;
}

const AppointmentSlotSchema = new Schema<IAppointmentSlot>({
    serviceId: { type: Schema.Types.ObjectId, ref: 'Service', required: true },
    appointmentDate: { type: String, required: true },
    capacity: { type: Number, required: true },
    bookedCount: { type: Number, default: 0 },
    lastQueueNumber: { type: Number, default: 0 },
    createdAt: { type: Date, default: Date.now }
});

AppointmentSlotSchema.index({ serviceId: 1, appointmentDate: 1 }, { unique: true });

export default model<IAppointmentSlot>('AppointmentSlot', AppointmentSlotSchema);
