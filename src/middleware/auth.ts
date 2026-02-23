import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';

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

    try {
        req.user = jwt.verify(token, process.env.JWT_SECRET!);

        // Check request-level cache to avoid duplicate DB lookups within same request
        // Note: Cache is scoped to single request only, not across requests
        const cachedUser = (req as any)._userCache;
        if (cachedUser?.id === req.user.id && Date.now() < cachedUser.expiresAt) {
            req.user = cachedUser.data;
            return next();
        }

        // Cache miss - fetch from database
        const user = await User.findById(req.user.id).select('isActive deletedAt role').lean();
        if (!user || user.deletedAt) {
            return res.status(401).json({ message: 'Unauthorized' });
        }
        if (user.isActive === false) {
            return res.status(403).json({ message: 'Account deactivated. Contact support.' });
        }

        // Update req.user with full data and cache it for this request only
        // Short TTL (30s) to handle edge cases where middleware runs multiple times
        req.user.role = user.role;
        req.user.isActive = user.isActive;
        (req as any)._userCache = {
            id: req.user.id,
            data: { ...req.user },
            expiresAt: Date.now() + 30000 // 30 seconds - reduced from 1 minute for safety
        };

        next();
    } catch(err) {
        return res.status(401).json({ message: 'Invalid token' });
    }
};
