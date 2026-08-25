import crypto from 'crypto';

// Deliberately excludes characters that are misread when a password is written
// down and typed back in: O/0, I/l/1, and similar.
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz';
const DIGITS = '23456789';

/**
 * Generate a temporary password for an account created on someone's behalf.
 *
 * Staff accounts are set up by their provider, who has to read the password out
 * or write it down, so it is drawn from an unambiguous alphabet and kept short
 * enough to pass on verbally. It is only ever valid until first use — the
 * account is flagged to force a change at sign-in.
 */
export const generateTempPassword = (length = 10): string => {
    const alphabet = LETTERS + DIGITS;
    const bytes = crypto.randomBytes(length);
    let out = '';
    for (let i = 0; i < length; i++) {
        out += alphabet[bytes[i] % alphabet.length];
    }
    // Guarantee at least one digit so it satisfies any downstream strength rule.
    if (!/[0-9]/.test(out)) {
        const idx = crypto.randomBytes(1)[0] % length;
        out = out.slice(0, idx) + DIGITS[crypto.randomBytes(1)[0] % DIGITS.length] + out.slice(idx + 1);
    }
    return out;
};
