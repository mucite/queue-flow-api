import crypto from 'crypto';
import axios from 'axios';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_API = `https://api.telegram.org/bot${BOT_TOKEN}`;

/**
 * Verify any payload Telegram signs for a Mini App.
 *
 * initData and the response from WebApp.requestContact() are signed the same
 * way — a urlencoded string whose `hash` is an HMAC over its other fields — so
 * one verifier serves both. Anything carrying a Telegram signature must go
 * through here: the contact payload names a phone number, and an unverified one
 * would let a caller claim any number they liked.
 *
 * Spec: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export function verifyInitData(initData: string): { valid: boolean; data: Record<string, string> } {
    if (!BOT_TOKEN) {
        console.error('[Telegram] TELEGRAM_BOT_TOKEN not configured');
        return { valid: false, data: {} };
    }

    try {
        const params = new URLSearchParams(initData);
        const hash = params.get('hash');
        if (!hash) return { valid: false, data: {} };

        // Build data-check string: all fields except hash, sorted alphabetically, joined with \n
        const entries: string[] = [];
        params.forEach((value, key) => {
            if (key !== 'hash') entries.push(`${key}=${value}`);
        });
        entries.sort();
        const dataCheckString = entries.join('\n');

        // Secret key = HMAC-SHA256("WebAppData", BOT_TOKEN)
        const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
        const computedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

        if (computedHash !== hash) {
            return { valid: false, data: {} };
        }

        // Parse all fields into an object
        const data: Record<string, string> = {};
        params.forEach((value, key) => {
            data[key] = value;
        });

        return { valid: true, data };
    } catch (error: any) {
        console.error('[Telegram] verifyInitData error:', error.message);
        return { valid: false, data: {} };
    }
}


export interface TelegramContact {
    userId: string;
    phoneNumber: string;
    firstName?: string;
    lastName?: string;
}

/**
 * Verify the payload WebApp.requestContact() hands back and pull the contact out.
 *
 * `expectedUserId` is not optional in spirit: without it a caller could present
 * a validly signed contact belonging to somebody else and have it linked to
 * their own session. Telegram signs that the contact is genuine, not that it
 * belongs to whoever is calling us.
 */
export function verifyContactResponse(
    response: string,
    expectedUserId: string,
    maxAgeSeconds = 300
): { valid: boolean; contact?: TelegramContact; reason?: string } {
    const { valid, data } = verifyInitData(response);
    if (!valid) return { valid: false, reason: 'signature' };

    const authDate = Number(data.auth_date || 0);
    if (!authDate || Date.now() / 1000 - authDate > maxAgeSeconds) {
        return { valid: false, reason: 'stale' };
    }

    let parsed: { user_id?: number; phone_number?: string; first_name?: string; last_name?: string };
    try {
        parsed = JSON.parse(data.contact || 'null');
    } catch {
        return { valid: false, reason: 'unparseable' };
    }

    if (!parsed?.user_id || !parsed.phone_number) {
        return { valid: false, reason: 'incomplete' };
    }

    if (String(parsed.user_id) !== String(expectedUserId)) {
        return { valid: false, reason: 'mismatch' };
    }

    return {
        valid: true,
        contact: {
            userId: String(parsed.user_id),
            phoneNumber: String(parsed.phone_number),
            firstName: parsed.first_name,
            lastName: parsed.last_name,
        },
    };
}

/**
 * Send a message via Telegram Bot API
 */
export async function sendTelegramMessage(
    chatId: string,
    text: string,
    parseMode: 'HTML' | 'Markdown' = 'HTML',
    replyMarkup?: Record<string, unknown>
): Promise<boolean> {
    if (!BOT_TOKEN) {
        console.warn('[Telegram] BOT_TOKEN not set, skipping message');
        return false;
    }

    try {
        const response = await axios.post(
            `${TELEGRAM_API}/sendMessage`,
            {
                chat_id: chatId,
                text,
                parse_mode: parseMode,
                ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
            },
            { timeout: 10000 }
        );
        return response.data?.ok === true;
    } catch (error: any) {
        console.error('[Telegram] sendMessage error:', error.response?.data || error.message);
        return false;
    }
}

/**
 * Register the command list Telegram shows in its menu.
 *
 * Commands are per language: Telegram picks by the user's client language and
 * falls back to the unscoped list, so the English set is registered without a
 * language and the Amharic set against 'am'.
 */
export async function setMyCommands(
    commands: { command: string; description: string }[],
    languageCode?: string
): Promise<boolean> {
    if (!BOT_TOKEN) return false;
    try {
        const response = await axios.post(`${TELEGRAM_API}/setMyCommands`, {
            commands,
            ...(languageCode ? { language_code: languageCode } : {}),
        });
        return response.data?.ok === true;
    } catch (error: any) {
        console.error('[Telegram] setMyCommands error:', error.response?.data || error.message);
        return false;
    }
}

/** The blue button beside the message box, which opens the Mini App. */
export async function setChatMenuButton(text: string, url: string): Promise<boolean> {
    if (!BOT_TOKEN) return false;
    try {
        const response = await axios.post(`${TELEGRAM_API}/setChatMenuButton`, {
            menu_button: { type: 'web_app', text, web_app: { url } },
        });
        return response.data?.ok === true;
    } catch (error: any) {
        console.error('[Telegram] setChatMenuButton error:', error.response?.data || error.message);
        return false;
    }
}

/**
 * Register webhook URL with Telegram
 */
export async function setWebhook(url: string): Promise<boolean> {
    if (!BOT_TOKEN) return false;

    const secret = process.env.TELEGRAM_WEBHOOK_SECRET || '';
    try {
        const response = await axios.post(`${TELEGRAM_API}/setWebhook`, {
            url,
            secret_token: secret,
        });
        console.log('[Telegram] setWebhook response:', response.data);
        return response.data?.ok === true;
    } catch (error: any) {
        console.error('[Telegram] setWebhook error:', error.message);
        return false;
    }
}