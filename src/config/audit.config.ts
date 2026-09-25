import { AuditAction } from '../models/AuditLog.js';

/**
 * Audit Configuration - Categorize actions by importance
 */

// CRITICAL: Financial and legal compliance - ALWAYS LOG
const CRITICAL_AUDITS: AuditAction[] = [
    // Subscription payments
    'SUBSCRIPTION_INIT',
    'SUBSCRIPTION_ACTIVATE',
    'SUBSCRIPTION_MANUAL_PAYMENT',

    // Security - Authentication
    'PASSWORD_CHANGE',
    '2FA_ENABLED',
    '2FA_RESET_BY_ADMIN',

    // Critical Business Events
    'APPOINTMENT_CANCEL',
    'APPOINTMENT_MISS',
    'NO_SHOW_FORGIVE',
    'CUSTOMER_BLOCK_LIFT',
    'CUSTOMER_BLOCK_MANUAL',
    'NO_SHOW_POLICY_UPDATE',
    'USER_DEACTIVATE',
    'USER_DELETE',
    'PROVIDER_REGISTER',
];

// IMPORTANT: Log for analytics and reporting
const IMPORTANT_AUDITS: AuditAction[] = [
    'LOGIN',
    'APPOINTMENT_CREATE',
    'APPOINTMENT_COMPLETE',
    'APPOINTMENT_SERVE',
    'SERVICE_CREATE',
    'SERVICE_UPDATE',
    'SERVICE_DELETE',
    'PROVIDER_UPDATE',
    'USER_UPDATE',
];

// LOW PRIORITY: Consider removing or sampling
export const LOW_PRIORITY_AUDITS: AuditAction[] = [
    'REGISTER',            // Redundant with User model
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