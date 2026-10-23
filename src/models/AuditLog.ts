import { Schema, model, Document, Types } from 'mongoose';

export type AuditAction =
    // Authentication
    | 'LOGIN' | 'REGISTER' | 'QUICK_REGISTER' | 'PASSWORD_CHANGE' | 'OTP_REQUESTED' | 'PHONE_VERIFIED' | 'OTP_RETRIEVED'
    // Two-Factor Authentication
    | 'BUSINESS_LOGIN_INITIATED' | '2FA_SETUP_INITIATED' | '2FA_ENABLED' | 'LOGIN_WITH_2FA' | 'LOGIN_WITH_BACKUP_CODE' | '2FA_RESET_BY_ADMIN'
    // Service Management
    | 'SERVICE_CREATE' | 'SERVICE_UPDATE' | 'SERVICE_DELETE'
    // Appointment Management
    | 'APPOINTMENT_CREATE' | 'APPOINTMENT_CANCEL' | 'APPOINTMENT_COMPLETE' | 'APPOINTMENT_MISS' | 'APPOINTMENT_SERVE' | 'APPOINTMENT_ARRIVED' | 'APPOINTMENT_HOLD' | 'APPOINTMENT_UPDATE' | 'APPOINTMENT_TRANSFER' | 'APPOINTMENT_FOLLOW_UP' | 'STAFF_ASSISTED_BOOKING'
    // Staff Management
    | 'STAFF_CREATE' | 'STAFF_UPDATE' | 'STAFF_DELETE'
    // User Management
    | 'USER_UPDATE' | 'USER_DEACTIVATE' | 'USER_REACTIVATE' | 'USER_DELETE'
    // Provider Management
    | 'PROVIDER_REGISTER' | 'PROVIDER_UPDATE' | 'PROVIDER_DELETE'
    // Admin Actions
    | 'SERVICE_APPROVE' | 'SERVICE_REJECT' | 'SERVICE_SUSPEND'
    // No-Show Management (business-side)
    | 'NO_SHOW_POLICY_UPDATE' | 'NO_SHOW_FORGIVE' | 'CUSTOMER_BLOCK_LIFT' | 'CUSTOMER_BLOCK_MANUAL'
    // Subscription (B2B)
    | 'SUBSCRIPTION_INIT' | 'SUBSCRIPTION_ACTIVATE' | 'SUBSCRIPTION_MANUAL_PAYMENT' | 'SUBSCRIPTION_REFUND_REQUESTED' | 'SUBSCRIPTION_RECOMPUTE';

export type UserRole = 'CUSTOMER' | 'STAFF' | 'PROVIDER' | 'ADMIN' | 'SYSTEM';

interface IAuditLog extends Document {
    userId?: Types.ObjectId;
    userRole?: UserRole;
    action: AuditAction;
    resource?: string;
    resourceId?: Types.ObjectId;
    details?: Record<string, any>;
    ip?: string;
    userAgent?: string;
    status: 'SUCCESS' | 'FAILED';
    errorMessage?: string;
    createdAt: Date;
}

const AuditLogSchema = new Schema<IAuditLog>({
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    userRole: { type: String, enum: ['CUSTOMER', 'STAFF', 'PROVIDER', 'ADMIN', 'SYSTEM'] },
    action: { type: String, required: true },
    resource: { type: String },
    resourceId: { type: Schema.Types.ObjectId },
    details: { type: Schema.Types.Mixed },
    ip: { type: String },
    userAgent: { type: String },
    status: { type: String, enum: ['SUCCESS', 'FAILED'], default: 'SUCCESS' },
    errorMessage: { type: String },
}, { timestamps: { createdAt: true, updatedAt: false } });

// Indexes for efficient querying
AuditLogSchema.index({ userId: 1, createdAt: -1 });
AuditLogSchema.index({ action: 1, createdAt: -1 });
AuditLogSchema.index({ userRole: 1, createdAt: -1 });
AuditLogSchema.index({ resourceId: 1, createdAt: -1 });
AuditLogSchema.index({ createdAt: -1 });

// TTL Index - Auto-delete logs older than 90 days
AuditLogSchema.index({ createdAt: 1 }, {
    expireAfterSeconds: 90 * 24 * 60 * 60,  // 90 days (7,776,000 seconds)
    name: 'ttl_audit_logs'
});

export default model<IAuditLog>('AuditLog', AuditLogSchema);