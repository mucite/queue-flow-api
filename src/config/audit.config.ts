import { AuditAction } from '../models/AuditLog.js';

/**
 * Audit Configuration - Categorize actions by importance
 */

// CRITICAL: Financial and legal compliance - ALWAYS LOG
export const CRITICAL_AUDITS: AuditAction[] = [
    // Financial Operations
    'WALLET_TOPUP',
    'WALLET_CHARGE',
    'WALLET_REFUND',
    'WALLET_RELEASE',
    'WALLET_HOLD',
    'PAYMENT_COMPLETE',
    'PAYOUT_REQUEST',
    'PAYOUT_COMPLETE',
    'BOOKING_FEE_REQUEST',
    'BOOKING_FEE_APPROVE',
    'BOOKING_FEE_DECLINE',
    'PENALTY_CHARGE',
    'SUBSCRIPTION_PAYMENT_COMPLETE',

    // Security - Authentication
    'PASSWORD_CHANGE',
    '2FA_ENABLED',
    '2FA_RESET_BY_ADMIN',

    // Critical Business Events
    'APPOINTMENT_CANCEL',  // Refund implications
    'APPOINTMENT_MISS',    // Penalty implications
    'DISPUTE_CREATE',
    'DISPUTE_RESOLVE_REFUND',
    'DISPUTE_REJECT',
    'USER_DEACTIVATE',
    'PROVIDER_REGISTER',
];

// IMPORTANT: Log for analytics and reporting
export const IMPORTANT_AUDITS: AuditAction[] = [
    'LOGIN',
    'APPOINTMENT_CREATE',
    'APPOINTMENT_COMPLETE',
    'APPOINTMENT_SERVE',
    'SERVICE_CREATE',
    'SERVICE_UPDATE',
    'SERVICE_DELETE',
    'SUBSCRIPTION_CREATE',
    'PAYMENT_INITIALIZE',
    'PROVIDER_UPDATE',
    'USER_UPDATE',
];

// LOW PRIORITY: Consider removing or sampling
export const LOW_PRIORITY_AUDITS: AuditAction[] = [
    'LOGOUT',              // Not useful
    'REGISTER',            // Redundant with User model
    'SLOT_UPDATE',         // Too frequent, use model timestamps
    'STAFF_CREATE',        // Redundant with Staff model
    'STAFF_UPDATE',        // Redundant with Staff model
    'STAFF_DELETE',        // Redundant with Staff model
    'SERVICE_APPROVE',     // Redundant with Service model status
    'SERVICE_REJECT',      // Redundant with Service model status
    'SERVICE_SUSPEND',     // Redundant with Service model status
    'USER_REACTIVATE',     // Use User model
    'PROVIDER_DELETE',     // Use Provider model
];

/**
 * Check if an audit action should be logged
 */
export function shouldLogAudit(action: AuditAction, mode: 'all' | 'important' | 'critical' = 'all'): boolean {
    switch (mode) {
        case 'critical':
            return CRITICAL_AUDITS.includes(action);
        case 'important':
            return CRITICAL_AUDITS.includes(action) || IMPORTANT_AUDITS.includes(action);
        case 'all':
        default:
            return true;
    }
}

/**
 * Get audit mode from environment
 */
export function getAuditMode(): 'all' | 'important' | 'critical' {
    const mode = process.env.AUDIT_MODE?.toLowerCase();
    if (mode === 'critical') return 'critical';
    if (mode === 'important') return 'important';
    return 'all';
}

/**
 * TTL configuration (in seconds)
 */
export const AUDIT_TTL = {
    // How long to keep audit logs
    AUDIT_LOGS: 90 * 24 * 60 * 60,      // 90 days
    SECURITY_EVENTS: 180 * 24 * 60 * 60, // 180 days

    // For aggressive cleanup
    MINIMAL: 30 * 24 * 60 * 60,         // 30 days
    SHORT: 60 * 24 * 60 * 60,           // 60 days
    STANDARD: 90 * 24 * 60 * 60,        // 90 days
    EXTENDED: 180 * 24 * 60 * 60,       // 180 days
    LONG: 365 * 24 * 60 * 60,           // 1 year
};