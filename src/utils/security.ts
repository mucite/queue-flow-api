import SecurityEvent, { SecurityEventType } from '../models/SecurityEvent.js';
import { sendToRole } from './eventBus.js';

export const logSecurityEvent = async (payload: {
    type: SecurityEventType;
    userId?: string;
    ip?: string;
    userAgent?: string;
    path?: string;
    method?: string;
    message?: string;
    meta?: Record<string, any>;
}) => {
    const event = await SecurityEvent.create({
        type: payload.type,
        userId: payload.userId,
        ip: payload.ip,
        userAgent: payload.userAgent,
        path: payload.path,
        method: payload.method,
        message: payload.message,
        meta: payload.meta
    });

    sendToRole('ADMIN', 'security-event-created', {
        id: event._id,
        type: event.type,
        userId: event.userId,
        ip: event.ip,
        message: event.message,
        createdAt: event.createdAt
    });

    return event;
};
