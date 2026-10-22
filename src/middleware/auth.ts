import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { renewSessionIfDue, verifySession } from '../utils/session.js';

interface AuthRequest extends Request {
    user?: any;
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
    const cookieToken = getCookieToken(req.headers.cookie);

    // Try tokens in order: Bearer first (Telegram), then cookie (web app).
    // If Bearer is present but invalid/expired, fall through to the cookie
    // so that normal browser sessions are never broken by a stale Bearer header.
    let token: string | undefined;
    if (headerToken) {
        try {
            jwt.verify(headerToken, process.env.JWT_SECRET!);
            token = headerToken; // Bearer is valid — use it
        } catch {
            token = cookieToken; // Bearer invalid — fall back to cookie
        }
    } else {
        token = cookieToken;
    }

    if (!token) return res.status(401).json({ message: 'Unauthorized' });

    const session = await verifySession(token);
    if (!session.ok) return res.status(session.status).json({ message: session.message });

    req.user = session.user;

    // A password someone else chose (new staff, or a reissue) must be replaced first
    if (req.user.mustChangePassword && !/\/auth\/(change-password|logout)(\/|\?|$)/.test(req.originalUrl)) {
        return res.status(403).json({
            code: 'PASSWORD_CHANGE_REQUIRED',
            message: 'Choose your own password before continuing.',
            messageAm: 'ከመቀጠልዎ በፊት የራስዎን የይለፍ ቃል ይምረጡ።',
        });
    }
    renewSessionIfDue(res, req.user, req.user.role);

    next();
};
