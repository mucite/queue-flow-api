import crypto from 'crypto';
import axios from 'axios';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_API = `https://api.telegram.org/bot${BOT_TOKEN}`;

/**
 * Verify Telegram WebApp initData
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

        // Check auth_date is not older than 1 hour
        const authDate = parseInt(params.get('auth_date') || '0', 10);
        if (Date.now() / 1000 - authDate > 3600) {
            console.warn('[Telegram] initData expired (auth_date too old)');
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

/**
 * Send a message via Telegram Bot API
 */
export async function sendTelegramMessage(
    chatId: string,
    text: string,
    parseMode: 'HTML' | 'Markdown' = 'HTML'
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