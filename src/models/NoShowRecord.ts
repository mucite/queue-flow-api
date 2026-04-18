import { Schema, model, Document, Types } from 'mongoose';

export interface INoShowRecord extends Document {
    providerId: Types.ObjectId;
    customerId: Types.ObjectId;
    appointmentId: Types.ObjectId;
    serviceId: Types.ObjectId;
    recordedAt: Date;
    source: 'AUTO_TIMEOUT' | 'STAFF_MARKED';
    forgiven: boolean;
    forgivenAt?: Date;
    forgivenBy?: Types.ObjectId;
    forgivenReason?: string;
}

const NoShowRecordSchema = new Schema<INoShowRecord>({
    providerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment', required: true, unique: true },
    serviceId: { type: Schema.Types.ObjectId, ref: 'Service', required: true },
    recordedAt: { type: Date, default: Date.now },
    source: { type: String, enum: ['AUTO_TIMEOUT', 'STAFF_MARKED'], required: true },
    forgiven: { type: Boolean, default: false },
    forgivenAt: { type: Date },
    forgivenBy: { type: Schema.Types.ObjectId, ref: 'User' },
    forgivenReason: { type: String },
});

NoShowRecordSchema.index({ providerId: 1, customerId: 1, forgiven: 1, recordedAt: -1 });
NoShowRecordSchema.index({ providerId: 1, recordedAt: -1 });

export default model<INoShowRecord>('NoShowRecord', NoShowRecordSchema);