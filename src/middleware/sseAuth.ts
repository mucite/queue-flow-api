import { NextFunction, Request, Response } from 'express';
import { verifySession } from '../utils/session.js';

interface AuthRequest extends Request {
    user?: any;
    sessionToken?: string;
}

const getCookieToken = (cookieHeader?: string) => {
    if (!cookieHeader) return undefined;
    const parts = cookieHeader.split(';').map(part => part.trim());
    for (const part of parts) {
        if (part.startsWith('qf_token=')) {
            return decodeURIComponent(part.slice('qf_token='.length));
        }
    }
    return undefined;
};

export default async (req: AuthRequest, res: Response, next: NextFunction) => {
    const headerToken = req.headers.authorization?.split(' ')[1];
    const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined;
    const cookieToken = getCookieToken(req.headers.cookie);
    const token = cookieToken || headerToken || queryToken;
    if (!token) return res.status(401).json({ message: 'Unauthorized' });

    const session = await verifySession(token);
    if (!session.ok) return res.status(session.status).json({ message: session.message });

    req.user = session.user;
    // Kept so the open connection can re-check the session while it lasts.
    req.sessionToken = token;
    next();
};
