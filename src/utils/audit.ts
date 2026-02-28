import { Request } from 'express';
import AuditLog, { AuditAction, UserRole } from '../models/AuditLog.js';
import { Types } from 'mongoose';
import { shouldLogAudit, getAuditMode } from '../config/audit.config.js';

/**
 * Mask an Ethiopian phone number for audit logs.
 * "0912345678" → "091****678"
 */
const maskPhone = (phone: string): string => {
    if (typeof phone !== 'string' || phone.length < 6) return '***';
    return phone.slice(0, 3) + '****' + phone.slice(-3);
};

/**
 * Recursively redact known sensitive fields before writing to audit log.
 * Mutates a shallow copy — does NOT mutate the original.
 */
const redactSensitive = (details: Record<string, any>): Record<string, any> => {
    const PHONE_KEYS = new Set(['phone', 'citizenPhone', 'normalizedPhone', 'payoutMobilePhone', 'payoutPhone']);
    const redacted: Record<string, any> = {};
    for (const [k, v] of Object.entries(details)) {
        if (PHONE_KEYS.has(k) && typeof v === 'string') {
            redacted[k] = maskPhone(v);
        } else {
            redacted[k] = v;
        }
    }
    return redacted;
};

interface AuditParams {
    userId?: string | Types.ObjectId;
    userRole?: UserRole;
    action: AuditAction;
    resource?: string;
    resourceId?: string | Types.ObjectId;
    details?: Record<string, any>;
    status?: 'SUCCESS' | 'FAILED';
    errorMessage?: string;
    ip?: string;
    userAgent?: string;
    force?: boolean;  // Force logging even if filtered by mode
}

/**
 * Log an audit event with smart filtering
 */
export const logAudit = async (params: AuditParams): Promise<void> => {
    try {
        // Always log failures regardless of mode
        const isFailure = params.status === 'FAILED';
        const isForced = params.force === true;
        const auditMode = getAuditMode();

        // Check if we should log this action
        if (!isFailure && !isForced && !shouldLogAudit(params.action, auditMode)) {
            // Skip logging for low-priority actions based on mode
            return;
        }

        // Sampling for successful LOGIN events (log only 10%)
        if (params.action === 'LOGIN' && params.status !== 'FAILED' && Math.random() > 0.1) {
            return; // Skip 90% of successful logins
        }

        await AuditLog.create({
            userId: params.userId,
            userRole: params.userRole,
            action: params.action,
            resource: params.resource,
            resourceId: params.resourceId,
            details: params.details ? redactSensitive(params.details) : undefined,
            status: params.status || 'SUCCESS',
            errorMessage: params.errorMessage,
            ip: params.ip,
            userAgent: params.userAgent,
            createdAt: new Date()
        });
    } catch (error) {
        // Don't throw errors for audit logging failures
        console.error('Failed to log audit event:', error);
    }
};

export const getClientIp = (req: Request): string | undefined => {
    // Try x-forwarded-for header first (for proxies/load balancers)
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
        const ip = forwarded.split(',')[0].trim();
        return normalizeIp(ip);
    }
    if (Array.isArray(forwarded) && forwarded.length > 0) {
        return normalizeIp(forwarded[0]);
    }

    // Fall back to req.ip or socket address
    const ip = req.ip || req.socket?.remoteAddress;
    return ip ? normalizeIp(ip) : undefined;
};

/**
 * Normalize IP address (convert IPv6 localhost to IPv4)
 */
const normalizeIp = (ip: string): string => {
    // Convert IPv6 localhost to IPv4
    if (ip === '::1' || ip === '::ffff:127.0.0.1') {
        return '127.0.0.1';
    }
    // Remove IPv6 prefix if present
    if (ip.startsWith('::ffff:')) {
        return ip.substring(7);
    }
    return ip;
};

/**
 * Log an audit event from an Express request
 */
export const logAuditFromRequest = async (
    req: Request,
    action: AuditAction,
    options?: {
        resource?: string;
        resourceId?: string | Types.ObjectId;
        details?: Record<string, any>;
        status?: 'SUCCESS' | 'FAILED';
        errorMessage?: string;
        force?: boolean;
    }
): Promise<void> => {
    const user = (req as any).user;

    await logAudit({
        userId: user?.id,
        userRole: user?.role,
        action,
        resource: options?.resource,
        resourceId: options?.resourceId,
        details: options?.details,
        status: options?.status,
        errorMessage: options?.errorMessage,
        ip: getClientIp(req),
        userAgent: req.headers['user-agent'],
        force: options?.force
    });
};