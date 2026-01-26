import { Request, Response, NextFunction } from 'express';

/**
 * Performance monitoring middleware
 * Logs warnings for requests that take longer than 100ms
 */
export function performanceMonitor(req: Request, res: Response, next: NextFunction) {
    const start = Date.now();
    const originalSend = res.send;

    // Override res.send to capture when response is sent
    res.send = function(data: any) {
        const duration = Date.now() - start;
        if (duration > 100) {
            console.warn(`[SLOW REQUEST] ${req.method} ${req.path} - ${duration}ms`);
        }
        return originalSend.call(this, data);
    };

    next();
}
