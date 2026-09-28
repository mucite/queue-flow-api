import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import User from '../models/User.js';
import { cacheService } from '../services/cache.service.js';
import { renewSessionIfDue } from '../utils/session.js';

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

    // Reject tokens that have been explicitly blacklisted (logged-out sessions)
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    if (await cacheService.isTokenBlacklisted(tokenHash)) {
        return res.status(401).json({ message: 'Session expired. Please log in again.' });
    }

    try {
        req.user = jwt.verify(token, process.env.JWT_SECRET!);

        // Check Redis cache first — avoids a DB hit on every authenticated request
        const cached = await cacheService.getUserStatus(req.user.id);
        let userIsActive: boolean;
        let userRole: string;
        let userDeletedAt: Date | null;
        let passwordChangedAt: Date | null;

        if (cached) {
            userIsActive = cached.isActive;
            userRole = cached.role;
            userDeletedAt = cached.deletedAt;
            passwordChangedAt = cached.passwordChangedAt ?? null;
        } else {
            // Cache miss — fetch from database and populate cache
            const user = await User.findById(req.user.id).select('isActive deletedAt role passwordChangedAt').lean();
            if (!user) return res.status(401).json({ message: 'Unauthorized' });
            userIsActive = user.isActive ?? true;
            userRole = user.role;
            userDeletedAt = user.deletedAt ?? null;
            passwordChangedAt = user.passwordChangedAt ?? null;
            cacheService.setUserStatus(req.user.id, { isActive: userIsActive, role: userRole, deletedAt: userDeletedAt, passwordChangedAt }); // fire-and-forget
        }

        if (userDeletedAt) {
            return res.status(401).json({ message: 'Unauthorized' });
        }
        // Sessions issued before the latest password change are no longer valid.
        // Compared in whole seconds, since iat has no sub-second precision.
        if (passwordChangedAt && req.user.iat < Math.floor(new Date(passwordChangedAt).getTime() / 1000)) {
            return res.status(401).json({ message: 'Session expired. Please log in again.' });
        }
        if (userIsActive === false) {
            return res.status(403).json({ message: 'Account deactivated. Contact support.' });
        }

        req.user.role = userRole;
        req.user.isActive = userIsActive;

        renewSessionIfDue(res, req.user, userRole);

        next();
    } catch(err) {
        return res.status(401).json({ message: 'Invalid token' });
    }
};
