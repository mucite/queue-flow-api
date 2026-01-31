import axios from 'axios';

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
    console.log('[Telegram] Verifying WebApp data...');
    console.log('[Telegram] Bot token configured:', !!TELEGRAM_BOT_TOKEN);
    console.log('[Telegram] Telegram enabled:', TELEGRAM_ENABLED);

    if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_ENABLED) {
        console.warn('[Telegram] Bot not configured or disabled');
        return false;
    }

    try {
        // Parse init data
        const params = new URLSearchParams(initData);
        const hash = params.get('hash');
        params.delete('hash');

        console.log('[Telegram] Hash present in initData:', !!hash);

        if (!hash) {
            console.log('[Telegram] No hash found in initData');
            return false;
        }

        // Create data check string
        const dataCheckArr: string[] = [];
        params.forEach((value, key) => {
            dataCheckArr.push(`${key}=${value}`);
        });
        dataCheckArr.sort();
        const dataCheckString = dataCheckArr.join('\n');

        console.log('[Telegram] Data check string created with', dataCheckArr.length, 'params');

        // Verify signature using bot token
        const crypto = require('crypto');
        const secretKey = crypto
            .createHmac('sha256', 'WebAppData')
            .update(TELEGRAM_BOT_TOKEN)
            .digest();
        const calculatedHash = crypto
            .createHmac('sha256', secretKey)
            .update(dataCheckString)
            .digest('hex');

        const isValid = calculatedHash === hash;
        console.log('[Telegram] Verification result:', isValid);

        return isValid;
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
 * Send payment invoice via Telegram Payments API
 * Uses Chapa's Telegram payment provider
 *
 * @param chatId - Telegram chat ID
 * @param title - Invoice title (max 32 chars)
 * @param description - Invoice description
 * @param payload - Bot-defined invoice payload (for verification)
 * @param currency - Currency code (ETB for Ethiopian Birr)
 * @param prices - Array of labeled prices
 * @returns Invoice message result
 */
export const sendTelegramInvoice = async (
    chatId: number,
    title: string,
    description: string,
    payload: string,
    currency: string,
    prices: Array<{ label: string; amount: number }>
): Promise<any> => {
    if (!TELEGRAM_ENABLED) {
        console.log('[Telegram] Disabled. Would have sent invoice:', title);
        return { ok: false, error: 'Telegram disabled' };
    }

    const TELEGRAM_PAYMENT_TOKEN = process.env.TELEGRAM_PAYMENT_TOKEN;
    if (!TELEGRAM_PAYMENT_TOKEN) {
        console.error('[Telegram] Payment token not configured');
        return { ok: false, error: 'Payment token not configured' };
    }

    try {
        const response = await axios.post(`${TELEGRAM_API_URL}/sendInvoice`, {
            chat_id: chatId,
            title: title.substring(0, 32), // Max 32 chars
            description: description.substring(0, 255), // Max 255 chars
            payload, // Bot-defined invoice payload (up to 128 bytes)
            provider_token: TELEGRAM_PAYMENT_TOKEN, // Chapa's Telegram payment token
            currency, // ETB for Ethiopian Birr
            prices, // Array of { label: string, amount: number (in cents) }
            // Optional: Add photo_url, need_name, need_phone_number, etc.
            need_name: false,
            need_phone_number: false,
            need_email: false,
            need_shipping_address: false,
            send_phone_number_to_provider: false,
            send_email_to_provider: false,
            is_flexible: false
        });

        if (response.data.ok) {
            console.log(`[Telegram] ✓ Invoice sent to ${chatId}`);
            return response.data;
        } else {
            console.error('[Telegram] ✗ Invoice send failed:', response.data);
            return response.data;
        }
    } catch (error: any) {
        console.error('[Telegram] Invoice send error:', error.message);
        return { ok: false, error: error.message };
    }
};

/**
 * Answer pre-checkout query
 * Must be called within 10 seconds of receiving pre_checkout_query
 */
export const answerPreCheckoutQuery = async (
    preCheckoutQueryId: string,
    ok: boolean,
    errorMessage?: string
): Promise<boolean> => {
    try {
        const response = await axios.post(`${TELEGRAM_API_URL}/answerPreCheckoutQuery`, {
            pre_checkout_query_id: preCheckoutQueryId,
            ok,
            error_message: errorMessage
        });

        return response.data.ok;
    } catch (error: any) {
        console.error('[Telegram] Answer pre-checkout error:', error.message);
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
    sendTelegramInvoice,
    answerPreCheckoutQuery,
    setTelegramWebhook,
    getBotInfo
};