import { EmailMessage } from 'cloudflare:email';

interface Env {
    MAIL: { send(message: EmailMessage): Promise<void> };
    FROM_ADDRESS: string;
    TO_ADDRESS: string;
    SHARED_SECRET: string;
}

const encoder = new TextEncoder();

/** Base64 of UTF-8 text, so Amharic business names survive the trip. */
const base64 = (value: string) => {
    let binary = '';
    for (const byte of encoder.encode(value)) binary += String.fromCharCode(byte);
    return btoa(binary);
};

/** RFC 2047 encoded-word, the only safe way to put non-ASCII in a header. */
const encodeHeader = (value: string) => `=?UTF-8?B?${base64(value)}?=`;

const sameSecret = (given: string, expected: string) => {
    const a = encoder.encode(given);
    const b = encoder.encode(expected);
    return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
};

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
        if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

        const token = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
        if (!env.SHARED_SECRET || !sameSecret(token, env.SHARED_SECRET)) {
            return new Response('Unauthorized', { status: 401 });
        }

        let body: { subject?: unknown; text?: unknown };
        try {
            body = await request.json();
        } catch {
            return new Response('Bad JSON', { status: 400 });
        }
        // Header injection guard: a subject must stay on one line
        const subject = String(body.subject || 'Teraye notice').replace(/[\r\n]+/g, ' ').slice(0, 200);
        const text = String(body.text || '').slice(0, 20_000);

        const domain = env.FROM_ADDRESS.split('@')[1];
        const raw = [
            `From: Teraye <${env.FROM_ADDRESS}>`,
            `To: <${env.TO_ADDRESS}>`,
            `Subject: ${encodeHeader(subject)}`,
            `Date: ${new Date().toUTCString()}`,
            `Message-ID: <${crypto.randomUUID()}@${domain}>`,
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
            'Content-Transfer-Encoding: base64',
            '',
            base64(text).replace(/.{76}/g, '$&\r\n'),
        ].join('\r\n');

        try {
            await env.MAIL.send(new EmailMessage(env.FROM_ADDRESS, env.TO_ADDRESS, raw));
        } catch (err) {
            console.error('send failed', err);
            return new Response('Send failed', { status: 502 });
        }
        return new Response('Sent', { status: 202 });
    },
};
