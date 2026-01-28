import { Request, Response, NextFunction } from 'express';

/**
 * Maintenance Mode Middleware
 *
 * Usage:
 * - Set MAINTENANCE_MODE=true in .env to enable
 * - Add allowed IPs to MAINTENANCE_ALLOWED_IPS (comma-separated)
 * - Routes listed in MAINTENANCE_BYPASS_ROUTES will always work
 */

const isMaintenanceMode = (): boolean => {
    return process.env.MAINTENANCE_MODE === 'true';
};

const getAllowedIPs = (): string[] => {
    const ips = process.env.MAINTENANCE_ALLOWED_IPS || '';
    return ips.split(',').map(ip => ip.trim()).filter(Boolean);
};

const getBypassRoutes = (): string[] => {
    // Routes that should always work even in maintenance mode
    const defaultBypass = [
        '/api/health',
        '/api/status',
    ];

    const customBypass = process.env.MAINTENANCE_BYPASS_ROUTES || '';
    const customRoutes = customBypass.split(',').map(route => route.trim()).filter(Boolean);

    return [...defaultBypass, ...customRoutes];
};

const getClientIp = (req: Request): string => {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string') {
        return forwarded.split(',')[0].trim();
    }
    if (Array.isArray(forwarded) && forwarded.length > 0) {
        return forwarded[0];
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
};

export const maintenanceMode = (req: Request, res: Response, next: NextFunction) => {
    // Skip if maintenance mode is not enabled
    if (!isMaintenanceMode()) {
        return next();
    }

    // Check if route is in bypass list
    const bypassRoutes = getBypassRoutes();
    const isRouteBypassed = bypassRoutes.some(route => req.path.startsWith(route));

    if (isRouteBypassed) {
        return next();
    }

    // Check if client IP is allowed
    const allowedIPs = getAllowedIPs();
    const clientIp = getClientIp(req);

    if (allowedIPs.length > 0 && allowedIPs.includes(clientIp)) {
        console.log(`[Maintenance] Allowing access from whitelisted IP: ${clientIp}`);
        return next();
    }

    // Return maintenance response
    const maintenanceMessage = process.env.MAINTENANCE_MESSAGE ||
        'System is currently under maintenance. Please try again later.';

    const estimatedTime = process.env.MAINTENANCE_ESTIMATED_TIME || null;

    console.log(`[Maintenance] Blocking request from ${clientIp} to ${req.path}`);

    return res.status(503).json({
        status: 'maintenance',
        message: maintenanceMessage,
        estimatedTime,
        timestamp: new Date().toISOString()
    });
};

/**
 * Health check endpoint - always accessible
 */
export const healthCheck = (req: Request, res: Response) => {
    const inMaintenance = isMaintenanceMode();

    res.status(inMaintenance ? 503 : 200).json({
        status: inMaintenance ? 'maintenance' : 'ok',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        environment: process.env.NODE_ENV || 'development',
        maintenance: {
            enabled: inMaintenance,
            message: inMaintenance ? (process.env.MAINTENANCE_MESSAGE || 'System under maintenance') : null,
            estimatedTime: inMaintenance ? process.env.MAINTENANCE_ESTIMATED_TIME : null
        }
    });
};

export default maintenanceMode;