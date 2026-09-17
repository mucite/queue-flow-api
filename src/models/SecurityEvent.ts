import { Schema, model, Document, Types } from 'mongoose';

export type SecurityEventType = 'LOGIN_RATE_LIMIT' | 'API_RATE_LIMIT' | 'STRICT_RATE_LIMIT' | 'READ_RATE_LIMIT' | 'BOOKING_RATE_LIMIT' | 'SMS_RATE_LIMIT' | 'SMS_SOURCE_RATE_LIMIT' | 'LOGIN_FAILED' | '2FA_SETUP_FAILED' | '2FA_LOGIN_FAILED' | 'BACKUP_CODE_FAILED' | '2FA_RESET';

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

// Indexes for performance optimization
SecurityEventSchema.index({ type: 1, createdAt: -1 });
SecurityEventSchema.index({ userId: 1, createdAt: -1 });
SecurityEventSchema.index({ ip: 1, createdAt: -1 });
SecurityEventSchema.index({ createdAt: -1 });

// TTL Index - Auto-delete security events older than 180 days
SecurityEventSchema.index({ createdAt: 1 }, {
    expireAfterSeconds: 180 * 24 * 60 * 60,  // 180 days (15,552,000 seconds)
    name: 'ttl_security_events'
});

export default model<ISecurityEvent>('SecurityEvent', SecurityEventSchema);
