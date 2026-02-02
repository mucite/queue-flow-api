/**
 * Cloudflare Turnstile Verification Utility
 *
 * FREE bot protection - no cost, unlimited requests
 * Docs: https://developers.cloudflare.com/turnstile/
 */

interface TurnstileResponse {
    success: boolean;
    'error-codes'?: string[];
    challenge_ts?: string;
    hostname?: string;
}

/**
 * Verify Turnstile token with Cloudflare API
 * @param token - The turnstile token from frontend
 * @param ip - Optional IP address of the user
 * @returns true if verification passed, false otherwise
 */
export async function verifyTurnstile(token: string, ip?: string): Promise<boolean> {
    const secretKey = process.env.TURNSTILE_SECRET_KEY;

    if (!secretKey) {
        console.warn('[Turnstile] Secret key not configured - skipping verification');
        return true; // Allow in development without breaking
    }

    if (!token) {
        console.warn('[Turnstile] No token provided');
        return false;
    }

    try {
        const formData = new URLSearchParams();
        formData.append('secret', secretKey);
        formData.append('response', token);
        if (ip) {
            formData.append('remoteip', ip);
        }

        const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: formData.toString(),
        });

        const data: TurnstileResponse = await response.json();

        if (!data.success) {
            console.warn('[Turnstile] Verification failed:', data['error-codes']);
            return false;
        }

        return true;
    } catch (error) {
        console.error('[Turnstile] Verification error:', error);
        // On error, fail closed (reject) for security
        return false;
    }
}

/**
 * Express middleware to verify Turnstile token
 * Expects token in request body as 'turnstileToken'
 */
export function requireTurnstile() {
    return async (req: any, res: any, next: any) => {
        const token = req.body?.turnstileToken;
        const ip = req.ip || req.headers['x-forwarded-for'] || req.connection.remoteAddress;

        const isValid = await verifyTurnstile(token, ip);

        if (!isValid) {
            return res.status(400).json({
                message: 'Bot verification failed. Please try again.',
                code: 'TURNSTILE_FAILED'
            });
        }

        next();
    };
}