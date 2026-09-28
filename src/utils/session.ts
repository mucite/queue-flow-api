import { Response } from 'express';
import jwt from 'jsonwebtoken';

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

// Session lifetime per role, in seconds. Providers get a long sliding session so
// they stay signed in on their own device; admins stay short-lived.
const SESSION_TTL: Record<string, number> = {
    ADMIN: 1 * HOUR,
    STAFF: 8 * HOUR,
    PROVIDER: 30 * DAY,
    CUSTOMER: 7 * DAY,
};

// Roles whose session is renewed on activity, so it only ends after
// SESSION_TTL of inactivity (or an explicit logout / deactivation).
const SLIDING_ROLES = new Set(['PROVIDER']);

// Renew at most once a day to avoid re-signing on every request.
const RENEW_AFTER = 1 * DAY;

export const sessionTtl = (role: string) => SESSION_TTL[role] ?? 2 * HOUR;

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
    if (remaining > sessionTtl(role) - RENEW_AFTER) return;
    issueSession(res, { _id: payload.id, role });
};
