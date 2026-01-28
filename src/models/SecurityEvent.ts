import { Schema, model, Document, Types } from 'mongoose';

export type SecurityEventType = 'LOGIN_RATE_LIMIT' | 'API_RATE_LIMIT' | 'LOGIN_FAILED' | '2FA_SETUP_FAILED' | '2FA_LOGIN_FAILED' | 'BACKUP_CODE_FAILED' | '2FA_RESET';

export interface ISecurityEvent extends Document {
    type: SecurityEventType;
    userId?: Types.ObjectId;
    ip?: string;
    userAgent?: string;
    path?: string;
    method?: string;
    message?: string;
    meta?: Record<string, any>;
    createdAt?: Date;
}

const SecurityEventSchema = new Schema<ISecurityEvent>({
    type: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    ip: { type: String },
    userAgent: { type: String },
    path: { type: String },
    method: { type: String },
    message: { type: String },
    meta: { type: Schema.Types.Mixed }
}, { timestamps: true });

export default model<ISecurityEvent>('SecurityEvent', SecurityEventSchema);
