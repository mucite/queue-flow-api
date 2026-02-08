import { Request } from 'express';
import { logAudit, getClientIp } from './audit.js';

/**
 * Parse time string (HH:MM) to minutes since midnight
 * @param value Time string in HH:MM format
 * @returns Minutes since midnight, or null if invalid
 */
export const parseTimeToMinutes = (value?: string): number | null => {
    if (!value) return null;
    const match = value.match(/^(\d{2}):(\d{2})$/);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return hours * 60 + minutes;
};

/**
 * Extract user agent string from request headers
 * Handles both string and array formats
 * @param req Express request object
 * @returns User agent string or undefined
 */
export const getUserAgent = (req: Request): string | undefined => {
    const value = req.headers['user-agent'];
    return typeof value === 'string' ? value : Array.isArray(value) ? value[0] : undefined;
};

/**
 * Helper to log audit events with consistent format
 * Automatically extracts IP and user agent from request
 * @param req Express request object
 * @param userId User ID performing the action
 * @param userRole User's role (ADMIN, STAFF, PROVIDER, CUSTOMER)
 * @param action Audit action type
 * @param resource Resource type (User, Service, Appointment, etc.)
 * @param resourceId ID of the resource being acted upon
 * @param details Additional details about the action
 */
export const logAuditAction = async (
    req: Request,
    userId: string,
    userRole: string,
    action: string,
    resource: string,
    resourceId: any,
    details?: any
): Promise<void> => {
    await logAudit({
        userId,
        userRole: userRole as any,
        action: action as any,
        resource,
        resourceId,
        details,
        ip: getClientIp(req),
        userAgent: getUserAgent(req)
    });
};

/**
 * Validate service hours (start time must be before end time)
 * @param startTime Start time in HH:MM format
 * @param endTime End time in HH:MM format
 * @returns Object with valid boolean and optional message
 */
export const validateServiceHours = (
    startTime: string,
    endTime: string
): { valid: boolean; message?: string } => {
    const startMinutes = parseTimeToMinutes(startTime);
    const endMinutes = parseTimeToMinutes(endTime);

    if (startMinutes === null || endMinutes === null || endMinutes <= startMinutes) {
        return { valid: false, message: 'Invalid service hours' };
    }

    return { valid: true };
};

/**
 * Validate service availability (exists, not deleted, active)
 * @param service Service object or null
 * @param errorKey Key to use for error messages ('message' or 'error')
 * @returns Object with valid boolean and optional error response
 */
export const validateServiceAvailability = (
    service: any,
    errorKey: 'message' | 'error' = 'message'
): { valid: boolean; errorResponse?: { status: number; json: any } } => {
    if (!service) {
        return {
            valid: false,
            errorResponse: {
                status: 404,
                json: { [errorKey]: 'Service not found' }
            }
        };
    }

    if (service.deletedAt) {
        return {
            valid: false,
            errorResponse: {
                status: 400,
                json: { [errorKey]: 'Service is no longer available' }
            }
        };
    }

    if (service.status !== 'ACTIVE') {
        return {
            valid: false,
            errorResponse: {
                status: 400,
                json: { [errorKey]: 'Service is not active' }
            }
        };
    }

    return { valid: true };
};

/**
 * Validate appointment ID from request params
 * @param paramId Parameter value from req.params.id (or similar)
 * @returns Object with valid boolean, optional appointmentId, and optional error response
 */
export const validateAppointmentId = (
    paramId: any
): { valid: boolean; appointmentId?: string; errorResponse?: { status: number; json: any } } => {
    const appointmentId = typeof paramId === 'string' ? paramId : undefined;

    if (!appointmentId) {
        return {
            valid: false,
            errorResponse: {
                status: 400,
                json: { message: 'Appointment ID is required' }
            }
        };
    }

    return { valid: true, appointmentId };
};
