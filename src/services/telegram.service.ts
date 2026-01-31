import axios from 'axios';
import crypto from 'crypto';

/**
 * Telegram Bot Service
 *
 * Integrates with Telegram Bot API for mini app functionality
 * Sends notifications via Telegram as a primary channel, SMS as fallback
 */

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_API_URL = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;
const TELEGRAM_ENABLED = process.env.TELEGRAM_ENABLED === 'true';

interface TelegramUser {
    id: number;
    first_name: string;
    last_name?: string;
    username?: string;
    language_code?: string;
}

/**
 * Verify Telegram WebApp data
 * Ensures requests are coming from legitimate Telegram mini app
 */
export const verifyTelegramWebAppData = (initData: string): boolean => {
    if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_ENABLED) {
        console.warn('[Telegram] Bot not configured or disabled');
        return false;
    }

    try {
        // Parse init data
        const params = new URLSearchParams(initData);
        const hash = params.get('hash');
        params.delete('hash');

        if (!hash) return false;

        // Create data check string
        const dataCheckArr: string[] = [];
        params.forEach((value, key) => {
            dataCheckArr.push(`${key}=${value}`);
        });
        dataCheckArr.sort();
        const dataCheckString = dataCheckArr.join('\n');

        // Verify signature using bot token
        const secretKey = crypto
            .createHmac('sha256', 'WebAppData')
            .update(TELEGRAM_BOT_TOKEN)
            .digest();
        const calculatedHash = crypto
            .createHmac('sha256', secretKey)
            .update(dataCheckString)
            .digest('hex');

        return calculatedHash === hash;
    } catch (error: any) {
        console.error('[Telegram] Verification error:', error.message);
        return false;
    }
};

/**
 * Parse Telegram user from init data
 */
export const parseTelegramUser = (initData: string): TelegramUser | null => {
    try {
        const params = new URLSearchParams(initData);
        const userStr = params.get('user');
        if (!userStr) return null;

        return JSON.parse(userStr);
    } catch (error: any) {
        console.error('[Telegram] Parse user error:', error.message);
        return null;
    }
};

/**
 * Send message to Telegram user
 * Primary notification channel (faster than SMS, free)
 */
export const sendTelegramMessage = async (
    chatId: number,
    message: string,
    parseMode: 'HTML' | 'Markdown' = 'HTML'
): Promise<boolean> => {
    if (!TELEGRAM_ENABLED) {
        console.log('[Telegram] Disabled. Would have sent:', message);
        return false;
    }

    try {
        const response = await axios.post(`${TELEGRAM_API_URL}/sendMessage`, {
            chat_id: chatId,
            text: message,
            parse_mode: parseMode
        });

        if (response.data.ok) {
            console.log(`[Telegram] ✓ Message sent to ${chatId}`);
            return true;
        } else {
            console.error('[Telegram] ✗ Send failed:', response.data);
            return false;
        }
    } catch (error: any) {
        console.error('[Telegram] Send error:', error.message);
        return false;
    }
};

/**
 * Send smart queue notification via Telegram
 * Falls back to SMS if Telegram fails
 */
export const sendQueueNotificationTelegram = async (
    chatId: number,
    serviceName: string,
    woreda: string,
    queueNumber: string,
    estimatedWaitMin: number,
    peopleAhead: number,
    queueSpeed: string
): Promise<boolean> => {
    const message = `🎯 <b>Your Turn Approaching!</b>

⏰ Estimated: <b>~${estimatedWaitMin} minutes</b>
📅 Service: ${serviceName}
📍 Location: ${woreda}
🎫 Your Number: <b>${queueNumber}</b>

📊 ${peopleAhead > 0 ? `${peopleAhead} ${peopleAhead === 1 ? 'person' : 'people'} ahead` : 'You\'re next!'}
${queueSpeed}

Please head over soon. Have your Fayda ID ready! 🪪`;

    return sendTelegramMessage(chatId, message);
};

/**
 * Send appointment confirmation via Telegram
 */
export const sendAppointmentConfirmationTelegram = async (
    chatId: number,
    serviceName: string,
    appointmentDate: string,
    queueNumber: string,
    bookingFee: number
): Promise<boolean> => {
    const date = new Date(appointmentDate);
    const dateStr = date.toLocaleDateString('en-US', {
        timeZone: 'Africa/Addis_Ababa',
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });
    const timeStr = date.toLocaleTimeString('en-US', {
        timeZone: 'Africa/Addis_Ababa',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
    });

    const message = `✅ <b>Appointment Confirmed!</b>

📅 ${dateStr}
⏰ ${timeStr}
🏢 ${serviceName}
🎫 Queue Number: <b>${queueNumber}</b>
💰 Fee Paid: ${bookingFee} Br

You'll receive a notification when it's almost your turn. See you soon! 👋`;

    return sendTelegramMessage(chatId, message);
};

/**
 * Set webhook for Telegram bot
 * Call this during server startup if using webhooks
 */
export const setTelegramWebhook = async (webhookUrl: string): Promise<boolean> => {
    if (!TELEGRAM_ENABLED) {
        console.log('[Telegram] Webhook setup skipped (disabled)');
        return false;
    }

    try {
        const response = await axios.post(`${TELEGRAM_API_URL}/setWebhook`, {
            url: webhookUrl,
            allowed_updates: ['message', 'callback_query']
        });

        if (response.data.ok) {
            console.log('[Telegram] ✓ Webhook set:', webhookUrl);
            return true;
        } else {
            console.error('[Telegram] ✗ Webhook failed:', response.data);
            return false;
        }
    } catch (error: any) {
        console.error('[Telegram] Webhook error:', error.message);
        return false;
    }
};


/**
 * Get bot info (for testing)
 */
export const getBotInfo = async (): Promise<any> => {
    if (!TELEGRAM_ENABLED) {
        return { ok: false, error: 'Telegram disabled' };
    }

    try {
        const response = await axios.get(`${TELEGRAM_API_URL}/getMe`);
        return response.data;
    } catch (error: any) {
        console.error('[Telegram] Get bot info error:', error.message);
        return { ok: false, error: error.message };
    }
};

export default {
    verifyTelegramWebAppData,
    parseTelegramUser,
    sendTelegramMessage,
    sendQueueNotificationTelegram,
    sendAppointmentConfirmationTelegram,
    setTelegramWebhook,
    getBotInfo
};