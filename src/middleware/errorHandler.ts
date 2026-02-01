import { Request, Response, NextFunction } from 'express';

/**
 * Enhanced Error Handler Middleware
 * Provides structured error responses, proper logging, and security filtering
 */

interface ErrorResponse {
    message: string;
    code?: string;
    status?: number;
    details?: any;
    stack?: string;
}

// Sensitive field patterns to redact from errors
const SENSITIVE_PATTERNS = [
    /password/i,
    /token/i,
    /apikey/i,
    /secret/i,
    /authorization/i,
    /cookie/i
];

// Check if field name is sensitive
const isSensitiveField = (field: string): boolean => {
    return SENSITIVE_PATTERNS.some(pattern => pattern.test(field));
};

// Redact sensitive data from error details
const redactSensitiveData = (data: any): any => {
    if (!data || typeof data !== 'object') return data;

    if (Array.isArray(data)) {
        return data.map(redactSensitiveData);
    }

    const redacted: any = {};
    for (const [key, value] of Object.entries(data)) {
        if (isSensitiveField(key)) {
            redacted[key] = '[REDACTED]';
        } else if (typeof value === 'object' && value !== null) {
            redacted[key] = redactSensitiveData(value);
        } else {
            redacted[key] = value;
        }
    }
    return redacted;
};

// Determine appropriate status code from error
const getStatusCode = (err: any): number => {
    // Explicit status code
    if (err.status && typeof err.status === 'number') return err.status;
    if (err.statusCode && typeof err.statusCode === 'number') return err.statusCode;

    // Mongoose validation errors
    if (err.name === 'ValidationError') return 400;
    if (err.name === 'CastError') return 400;

    // JWT/Auth errors
    if (err.name === 'UnauthorizedError') return 401;
    if (err.name === 'JsonWebTokenError') return 401;
    if (err.name === 'TokenExpiredError') return 401;

    // MongoDB errors
    if (err.name === 'MongoError' && err.code === 11000) return 409; // Duplicate key

    // Default to 500
    return 500;
};

export default (err: any, req: Request, res: Response, next: NextFunction) => {
    const statusCode = getStatusCode(err);
    const isProduction = process.env.NODE_ENV === 'production';

    // Build error response
    const errorResponse: ErrorResponse = {
        message: err.message || 'Internal Server Error',
        status: statusCode
    };

    // Add error code if available
    if (err.code) {
        errorResponse.code = err.code;
    }

    // Add details in development or for non-500 errors
    if (!isProduction || statusCode < 500) {
        if (err.errors) {
            errorResponse.details = redactSensitiveData(err.errors);
        }
        if (err.details) {
            errorResponse.details = redactSensitiveData(err.details);
        }
    }

    // Add stack trace in development only
    if (!isProduction && err.stack) {
        errorResponse.stack = err.stack;
    }

    // Log error with context (but don't log sensitive data)
    const logContext = {
        timestamp: new Date().toISOString(),
        method: req.method,
        path: req.path,
        statusCode,
        errorName: err.name,
        errorMessage: err.message,
        userId: (req as any).user?.id,
        userRole: (req as any).user?.role,
        ip: req.ip || req.socket.remoteAddress
    };

    // Log based on severity
    if (statusCode >= 500) {
        console.error('[ERROR HANDLER] Server Error:', logContext);
        console.error('[ERROR HANDLER] Stack:', err.stack);
    } else if (statusCode >= 400) {
        console.warn('[ERROR HANDLER] Client Error:', logContext);
    }

    // Send response
    res.status(statusCode).json(errorResponse);
};
