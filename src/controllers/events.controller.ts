import { Request, Response } from 'express';
import { addClient, removeClient } from '../utils/eventBus.js';
import { verifySession } from '../utils/session.js';

interface AuthRequest extends Request {
    user?: any;
    sessionToken?: string;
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

        // Each heartbeat also re-checks the token this connection opened with. When
        // it is no longer valid the stream is closed rather than flagged as logged
        // out: the browser reconnects with its current cookie, so a session that
        // was renewed in the meantime carries on, and a revoked one (logout,
        // password change, deactivation) is refused with a 401 on reconnect.
        let checking = false;
        const heartbeatId = setInterval(async () => {
            if (!safeWrite(': keep-alive\n\n')) {
                clearInterval(heartbeatId);
                removeClient(clientId);
                return;
            }
            if (checking || !req.sessionToken) return;
            checking = true;
            try {
                const session = await verifySession(req.sessionToken);
                if (!session.ok) {
                    clearInterval(heartbeatId);
                    removeClient(clientId);
                    res.end();
                }
            } finally {
                checking = false;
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
