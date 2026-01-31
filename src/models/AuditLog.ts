import { Schema, model, Document, Types } from 'mongoose';

export type AuditAction =
    // Authentication
    | 'LOGIN' | 'LOGOUT' | 'REGISTER' | 'PASSWORD_CHANGE'
    // FIN/VeriFayda Authentication
    | 'FIN_LOGIN' | 'FIN_REGISTRATION_INITIATED' | 'FIN_REGISTRATION_COMPLETED' | 'FIN_AUTH_FAILED' | 'FIN_LINKED'
    // Two-Factor Authentication
    | 'BUSINESS_LOGIN_INITIATED' | '2FA_SETUP_INITIATED' | '2FA_ENABLED' | 'LOGIN_WITH_2FA' | 'LOGIN_WITH_BACKUP_CODE' | '2FA_RESET_BY_ADMIN'
    // Service Management
    | 'SERVICE_CREATE' | 'SERVICE_UPDATE' | 'SERVICE_DELETE'
    // Appointment Management
    | 'APPOINTMENT_CREATE' | 'APPOINTMENT_CANCEL' | 'APPOINTMENT_COMPLETE' | 'APPOINTMENT_MISS' | 'APPOINTMENT_SERVE'
    // Staff Management
    | 'STAFF_CREATE' | 'STAFF_UPDATE' | 'STAFF_DELETE'
    // Wallet & Financial
    | 'WALLET_TOPUP' | 'WALLET_CHARGE' | 'WALLET_REFUND' | 'WALLET_RELEASE' | 'WALLET_HOLD'
    | 'BOOKING_FEE_REQUEST' | 'BOOKING_FEE_APPROVE' | 'BOOKING_FEE_DECLINE'
    | 'PENALTY_CHARGE' | 'PAYOUT_REQUEST' | 'PAYOUT_COMPLETE'
    // User Management
    | 'USER_UPDATE' | 'USER_DELETE' | 'USER_DEACTIVATE' | 'USER_REACTIVATE'
    // Provider Management
    | 'PROVIDER_REGISTER' | 'PROVIDER_UPDATE' | 'PROVIDER_DELETE'
    // Admin Actions
    | 'SERVICE_APPROVE' | 'SERVICE_REJECT' | 'SERVICE_SUSPEND'
    // Dispute Management
    | 'DISPUTE_CREATE' | 'DISPUTE_RESOLVE_REFUND' | 'DISPUTE_REJECT'
    // Telegram Integration
    | 'TELEGRAM_ACCOUNT_LINKED'
    // Other
    | 'SLOT_UPDATE' | 'SUBSCRIPTION_CREATE' | 'PAYMENT_INITIALIZE' |'PAYMENT_COMPLETE' |  'SUBSCRIPTION_PAYMENT_COMPLETE';

export type UserRole = 'CUSTOMER' | 'STAFF' | 'PROVIDER' | 'ADMIN' | 'SYSTEM';

export interface IAuditLog extends Document {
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
    createdAt: { type: Date, default: Date.now }
});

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