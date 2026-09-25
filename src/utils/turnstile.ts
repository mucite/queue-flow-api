/**
 * Cloudflare Turnstile bot check for web bookings.
 * Docs: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 *
 * The booking page shows the widget and sends its token as `turnstileToken`.
 * Tokens are single use and expire after 5 minutes; the page fetches a new one
 * after any failed attempt.
 *
 * Only a bad token is refused. If Cloudflare cannot be reached, or rejects our
 * own secret, the booking goes through and the problem is logged: an outage or
 * a key mix-up on our side must not stop every customer from booking.
 * TURNSTILE_ENFORCE=false switches to logging only, without a deploy.
 */
import type { Request, Response, NextFunction } from 'express';

interface SiteverifyResponse {
    success: boolean;
    'error-codes'?: string[];
    hostname?: string;
}

type Verdict = 'PASS' | 'BAD_TOKEN' | 'UNAVAILABLE';

// Codes that mean our configuration is wrong rather than the visitor
const OUR_FAULT = new Set(['missing-input-secret', 'invalid-input-secret', 'internal-error']);

const verify = async (token: string, ip: string | undefined, secret: string): Promise<{ verdict: Verdict; codes?: string[] }> => {
    const form = new URLSearchParams({ secret, response: token });
    if (ip) form.append('remoteip', ip);
    try {
        const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: form.toString(),
            signal: AbortSignal.timeout(5000),
        });
        const data = (await res.json()) as SiteverifyResponse;
        if (data.success) return { verdict: 'PASS' };
        const codes = data['error-codes'] ?? [];
        return { verdict: codes.some(c => OUR_FAULT.has(c)) ? 'UNAVAILABLE' : 'BAD_TOKEN', codes };
    } catch (error) {
        return { verdict: 'UNAVAILABLE', codes: [(error as Error).name] };
    }
};

export function requireTurnstile() {
    return async (req: Request, res: Response, next: NextFunction) => {
        const secret = process.env.TURNSTILE_SECRET_KEY;
        if (!secret) return next();

        const token = typeof req.body?.turnstileToken === 'string' ? req.body.turnstileToken : '';
        const enforce = process.env.TURNSTILE_ENFORCE !== 'false';
        const { verdict, codes } = token
            ? await verify(token, req.ip, secret)
            : { verdict: 'BAD_TOKEN' as Verdict, codes: ['missing-input-response'] };

        if (verdict === 'PASS') return next();
        if (verdict === 'UNAVAILABLE') {
            console.error('[Turnstile] check could not run, allowing booking:', codes);
            return next();
        }
        console.warn(`[Turnstile] ${enforce ? 'refused' : 'would refuse (log only)'} booking:`, codes);
        if (!enforce) return next();
        return res.status(400).json({
            message: 'Bot check failed. Please complete the check and try again.',
            code: 'TURNSTILE_FAILED',
        });
    };
}
