import { Request, Response } from 'express';
import { addClient, removeClient } from '../utils/eventBus.js';

interface AuthRequest extends Request {
    user?: any;
}

export const connectEvents = async (req: AuthRequest, res: Response) => {
    try {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no'); // Disable nginx buffering

        if (typeof (res as any).flushHeaders === 'function') {
            (res as any).flushHeaders();
        }

        const userId = String(req.user?.id || '');
        const role = String(req.user?.role || '');
        const clientId = addClient(userId, role, res);

        // Safe write helper
        const safeWrite = (data: string): boolean => {
            if (res.writableEnded || res.destroyed) {
                return false;
            }
            try {
                return res.write(data);
            } catch (error) {
                console.error('SSE write error:', error);
                return false;
            }
        };

        safeWrite('event: connected\n');
        safeWrite(`data: ${JSON.stringify({ ok: true })}\n\n`);

        const heartbeatId = setInterval(() => {
            if (!safeWrite(': keep-alive\n\n')) {
                clearInterval(heartbeatId);
                removeClient(clientId);
            }
        }, 25000);

        req.on('close', () => {
            clearInterval(heartbeatId);
            removeClient(clientId);
        });

        res.on('error', (error) => {
            console.error('SSE connection error:', error);
            clearInterval(heartbeatId);
            removeClient(clientId);
        });
    } catch (error) {
        console.error('Failed to establish SSE connection:', error);
        if (!res.headersSent) {
            res.status(500).json({ message: 'Failed to establish event stream' });
        }
    }
};
