import { Request, Response, NextFunction } from 'express';

/**
 * Performance monitoring middleware
 */
export function performanceMonitor(req: Request, res: Response, next: NextFunction) {
    const start = Date.now();
    const originalSend = res.send;

    // Override res.send to capture when a response is sent
    res.send = function(data: any) {
        const duration = Date.now() - start;
        const threshold = req.path.includes('/login') || req.path.includes('/register') ? 200 : 100;
        if (duration > threshold) {
            console.warn(`[SLOW REQUEST] ${req.method} ${req.path} - ${duration}ms`);
        }
        return originalSend.call(this, data);
    };

    next();
}
