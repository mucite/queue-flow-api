import { Schema, model, Document } from 'mongoose';

export interface IOTP extends Document {
    phone: string;
    otp: string;
    purpose: 'PHONE_VERIFICATION' | 'LOGIN' | 'PASSWORD_RESET';
    expiresAt: Date;
    attempts: number;
    verified: boolean;
    smsSent: boolean; // Track if SMS was successfully delivered
    smsFailureReason?: string; // Store reason if SMS failed
    createdAt: Date;
}

const OTPSchema = new Schema<IOTP>({
    phone: { type: String, required: true, index: true },
    otp: { type: String, required: true },
    purpose: {
        type: String,
        enum: ['PHONE_VERIFICATION', 'LOGIN', 'PASSWORD_RESET'],
        required: true
    },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    verified: { type: Boolean, default: false },
    smsSent: { type: Boolean, default: false },
    smsFailureReason: { type: String }
}, { timestamps: true });

// Auto-delete expired OTPs (MongoDB TTL index)
OTPSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// Compound index for faster lookups
OTPSchema.index({ phone: 1, purpose: 1, verified: 1 });

export default model<IOTP>('OTP', OTPSchema);