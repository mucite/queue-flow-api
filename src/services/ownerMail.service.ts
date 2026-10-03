import axios from 'axios';

/**
 * Email the platform owner about business events: a provider signing up, a
 * subscription being paid.
 *
 * The mail itself is sent by a Cloudflare Worker (cloudflare/owner-mail) that
 * holds a send_email binding locked to the owner's verified address, so this
 * side only needs the Worker's URL and the shared secret. Unset either one and
 * notices are skipped, which keeps local and test runs quiet.
 */
const OWNER_MAIL_URL = process.env.OWNER_MAIL_URL || '';
const OWNER_MAIL_SECRET = process.env.OWNER_MAIL_SECRET || '';

/**
 * Never throws: a notice is a courtesy, and a mail outage must not fail the
 * registration or payment that triggered it.
 */
export const notifyOwner = async (subject: string, lines: string[]): Promise<void> => {
    if (!OWNER_MAIL_URL || !OWNER_MAIL_SECRET) return;
    try {
        await axios.post(
            OWNER_MAIL_URL,
            { subject, text: lines.join('\n') },
            { headers: { Authorization: `Bearer ${OWNER_MAIL_SECRET}` }, timeout: 10_000 }
        );
    } catch (err: any) {
        console.error('[owner-mail] send failed:', err?.response?.status ?? err?.message);
    }
};
