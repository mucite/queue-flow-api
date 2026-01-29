import { Request } from 'express';
import AuditLog, { AuditAction, UserRole } from '../models/AuditLog';
import { Types } from 'mongoose';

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
}

/**
 * Log an audit event
 */
export const logAudit = async (params: AuditParams): Promise<void> => {
    try {
        await AuditLog.create({
            userId: params.userId,
            userRole: params.userRole,
            action: params.action,
            resource: params.resource,
            resourceId: params.resourceId,
            details: params.details,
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
        userAgent: req.headers['user-agent']
    });
};