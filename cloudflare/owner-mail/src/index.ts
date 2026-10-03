import { EmailMessage } from 'cloudflare:email';
import { renderHtml, renderText, type MailContent } from './template';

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

/** MIME bodies are wrapped at 76 characters per line. */
const base64Body = (value: string) => base64(value).replace(/.{76}/g, '$&\r\n');

/** RFC 2047 encoded-word, the only safe way to put non-ASCII in a header. */
const encodeHeader = (value: string) => `=?UTF-8?B?${base64(value)}?=`;

const sameSecret = (given: string, expected: string) => {
    const a = encoder.encode(given);
    const b = encoder.encode(expected);
    return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
};

const clip = (value: unknown, max: number) => String(value ?? '').slice(0, max);

/** Accept only the fields the template knows, each with a length cap. */
const readContent = (body: Record<string, unknown>): MailContent | null => {
    // Older callers sent { subject, text }; render those as a title and lead line
    const title = clip(body.title || body.subject, 200).trim();
    if (!title) return null;
    const intro = body.intro || body.text;
    const rows = Array.isArray(body.rows)
        ? body.rows
            .filter((row): row is unknown[] => Array.isArray(row) && row.length === 2)
            .slice(0, 30)
            .map(([label, value]) => [clip(label, 100), clip(value, 1000)] as [string, string])
        : undefined;
    const action = body.action && typeof body.action === 'object'
        ? { label: clip((body.action as any).label, 60), url: clip((body.action as any).url, 500) }
        : undefined;
    return {
        title,
        intro: intro ? clip(intro, 1000) : undefined,
        rows,
        action,
        note: body.note ? clip(body.note, 300) : undefined,
    };
};

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
        if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

        const token = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
        if (!env.SHARED_SECRET || !sameSecret(token, env.SHARED_SECRET)) {
            return new Response('Unauthorized', { status: 401 });
        }

        let body: Record<string, unknown>;
        try {
            body = await request.json();
        } catch {
            return new Response('Bad JSON', { status: 400 });
        }
        const content = readContent(body);
        if (!content) return new Response('title is required', { status: 400 });
        // Header injection guard: a subject must stay on one line
        const subject = clip(body.subject || content.title, 200).replace(/[\r\n]+/g, ' ');

        const domain = env.FROM_ADDRESS.split('@')[1];
        const boundary = `teraye-${crypto.randomUUID()}`;
        const raw = [
            `From: Teraye <${env.FROM_ADDRESS}>`,
            `To: <${env.TO_ADDRESS}>`,
            `Subject: ${encodeHeader(subject)}`,
            `Date: ${new Date().toUTCString()}`,
            `Message-ID: <${crypto.randomUUID()}@${domain}>`,
            'MIME-Version: 1.0',
            `Content-Type: multipart/alternative; boundary="${boundary}"`,
            '',
            `--${boundary}`,
            'Content-Type: text/plain; charset=UTF-8',
            'Content-Transfer-Encoding: base64',
            '',
            base64Body(renderText(content)),
            `--${boundary}`,
            'Content-Type: text/html; charset=UTF-8',
            'Content-Transfer-Encoding: base64',
            '',
            base64Body(renderHtml(content)),
            `--${boundary}--`,
            '',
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
