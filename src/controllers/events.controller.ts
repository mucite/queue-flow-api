import { Request, Response } from 'express';
import { addClient, removeClient } from '../utils/eventBus.js';

interface AuthRequest extends Request {
    user?: any;
}

export const connectEvents = async (req: AuthRequest, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    if (typeof (res as any).flushHeaders === 'function') {
        (res as any).flushHeaders();
    }

    const userId = String(req.user?.id || '');
    const role = String(req.user?.role || '');
    const clientId = addClient(userId, role, res);

    res.write('event: connected\n');
    res.write(`data: ${JSON.stringify({ ok: true })}\n\n`);

    const heartbeatId = setInterval(() => {
        res.write(': keep-alive\n\n');
    }, 25000);

    req.on('close', () => {
        clearInterval(heartbeatId);
        removeClient(clientId);
    });
};
