import { Response } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import User from '../models/User.js';
import { cacheService } from '../services/cache.service.js';

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

// Session lifetime per role, in seconds — how long a session may sit unused. Every role slides
// (below), so these are idle limits, not hard cutoffs. They were hard cutoffs for everyone but
// providers — admin 1h, staff 8h, customer 7d — so closing the browser, or coming back the next
// day, meant signing in again. Admins, who can reach every provider, keep the shortest window.
const SESSION_TTL: Record<string, number> = {
    ADMIN: 1 * DAY,
    STAFF: 30 * DAY,
    PROVIDER: 30 * DAY,
    CUSTOMER: 30 * DAY,
};

// Roles whose session is renewed on activity, so it only ends after
// SESSION_TTL of inactivity (or an explicit logout / deactivation).
const SLIDING_ROLES = new Set(['ADMIN', 'STAFF', 'PROVIDER', 'CUSTOMER']);

// Renew at most once a day to avoid re-signing on every request — or at half the lifetime, for a
// session shorter than two days (an admin's day would otherwise renew on every request).
const RENEW_AFTER = 1 * DAY;
const renewAfter = (ttl: number) => Math.min(RENEW_AFTER, Math.floor(ttl / 2));

const sessionTtl = (role: string) => SESSION_TTL[role] ?? 2 * HOUR;

export const issueSession = (res: Response, user: { _id: unknown; role: string }): string => {
    const ttl = sessionTtl(user.role);
    const token = jwt.sign({ id: String(user._id), role: user.role }, process.env.JWT_SECRET!, { expiresIn: ttl });
    res.cookie('qf_token', token, {
        httpOnly: true,
        sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: ttl * 1000,
        path: '/'
    });
    // Bearer clients (Telegram, apps storing the token) pick the renewed token up from here.
    res.setHeader('X-Session-Token', token);
    return token;
};

// Called by the auth middleware on every authenticated request. Keyed on remaining
// lifetime rather than age, so tokens issued before sliding sessions existed
// (2h / 8h) are upgraded on their next request instead of expiring.
export const renewSessionIfDue = (res: Response, payload: { id: string; exp?: number }, role: string) => {
    if (!SLIDING_ROLES.has(role) || !payload.exp) return;
    const remaining = payload.exp - Math.floor(Date.now() / 1000);
    if (remaining > sessionTtl(role) - renewAfter(sessionTtl(role))) return;
    issueSession(res, { _id: payload.id, role });
};

export type SessionCheck =
    | { ok: true; user: any }
    | { ok: false; status: 401 | 403; message: string };

// Everything that decides whether a token is still a live session: signature and
// expiry, logout blacklist, account deleted or deactivated, and password changed
// since the token was issued. Shared by the auth middleware and live-event
// connections, which re-check it while they stay open.
export const verifySession = async (token: string): Promise<SessionCheck> => {
    // Reject tokens that have been explicitly blacklisted (logged-out sessions)
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    if (await cacheService.isTokenBlacklisted(tokenHash)) {
        return { ok: false, status: 401, message: 'Session expired. Please log in again.' };
    }

    try {
        const user: any = jwt.verify(token, process.env.JWT_SECRET!);

        // Check Redis cache first — avoids a DB hit on every authenticated request
        const cached = await cacheService.getUserStatus(user.id);
        let userIsActive: boolean;
        let userRole: string;
        let userDeletedAt: Date | null;
        let passwordChangedAt: Date | null;
        let mustChangePassword: boolean;

        if (cached) {
            userIsActive = cached.isActive;
            userRole = cached.role;
            userDeletedAt = cached.deletedAt;
            passwordChangedAt = cached.passwordChangedAt ?? null;
            mustChangePassword = cached.mustChangePassword ?? false;
        } else {
            // Cache miss — fetch from database and populate cache
            const found = await User.findById(user.id).select('isActive deletedAt role passwordChangedAt mustChangePassword').lean();
            if (!found) return { ok: false, status: 401, message: 'Unauthorized' };
            userIsActive = found.isActive ?? true;
            userRole = found.role;
            userDeletedAt = found.deletedAt ?? null;
            passwordChangedAt = found.passwordChangedAt ?? null;
            mustChangePassword = found.mustChangePassword ?? false;
            cacheService.setUserStatus(user.id, { isActive: userIsActive, role: userRole, deletedAt: userDeletedAt, passwordChangedAt, mustChangePassword }); // fire-and-forget
        }

        if (userDeletedAt) {
            return { ok: false, status: 401, message: 'Unauthorized' };
        }
        // Sessions issued before the latest password change are no longer valid.
        // Compared in whole seconds, since iat has no sub-second precision.
        if (passwordChangedAt && user.iat < Math.floor(new Date(passwordChangedAt).getTime() / 1000)) {
            return { ok: false, status: 401, message: 'Session expired. Please log in again.' };
        }
        if (userIsActive === false) {
            return { ok: false, status: 403, message: 'Account deactivated. Contact support.' };
        }

        user.role = userRole;
        user.isActive = userIsActive;
        user.mustChangePassword = mustChangePassword;
        return { ok: true, user };
    } catch {
        return { ok: false, status: 401, message: 'Invalid token' };
    }
};
