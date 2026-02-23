import axios from 'axios';

const AFROMESSAGE_API_URL = process.env.AFROMESSAGE_API_URL || 'https://api.afromessage.com';
const AFROMESSAGE_API_KEY = process.env.AFROMESSAGE_API_KEY || '';
const AFROMESSAGE_SENDER_ID = process.env.AFROMESSAGE_SENDER_ID || '';
const SMS_ENABLED = process.env.SMS_ENABLED === 'true';

interface AfroMessageResponse {
    acknowledge: string;
    response?: {
        errors?: string[];
    };
}

/**
 * Send SMS via AfroMessage API
 */
export const sendSMS = async (to: string, message: string): Promise<boolean> => {
    if (!SMS_ENABLED) {
        console.log('[SMS] Disabled. Would have sent to', to);
        console.log('[SMS] Message:', message);
        return false;
    }

    if (!AFROMESSAGE_API_KEY) {
        console.error('[SMS] Error: AFROMESSAGE_API_KEY not configured');
        return false;
    }

    // Normalize the phone number (ensure it starts with +251 or 251)
    let normalizedPhone = to.trim();
    if (normalizedPhone.startsWith('0')) {
        normalizedPhone = '+251' + normalizedPhone.substring(1);
    } else if (normalizedPhone.startsWith('9')) {
        normalizedPhone = '+251' + normalizedPhone;
    } else if (normalizedPhone.startsWith('251') && !normalizedPhone.startsWith('+')) {
        normalizedPhone = '+' + normalizedPhone;
    }

    try {
        console.log('[SMS] Sending to', normalizedPhone);

        // AfroMessage API uses GET with query parameters
        const response = await axios.get<AfroMessageResponse>(
            `${AFROMESSAGE_API_URL}/api/send`,
            {
                params: {
                    sender: AFROMESSAGE_SENDER_ID,
                    to: normalizedPhone,
                    message: message
                },
                headers: {
                    'Authorization': `Bearer ${AFROMESSAGE_API_KEY}`,
                    'Accept': 'application/json'
                },
                timeout: 10000 // 10 seconds timeout
            }
        );

        if (response.status === 200 && response.data.acknowledge === 'success') {
            console.log('[SMS] Sent successfully to', normalizedPhone);
            return true;
        } else {
            console.error('[SMS] Failed with status', response.status);
            if (response.data.response?.errors) {
                console.error('[SMS] Errors:', response.data.response.errors);
            }
            return false;
        }
    } catch (error: any) {
        console.error('[SMS] Error sending:', error.message);
        if (error.response) {
            console.error('[SMS] Response status:', error.response.status);
            console.error('[SMS] Response data:', error.response.data);
        }
        return false;
    }
};

/**
 * SMART QUEUE SMS ⭐ INTELLIGENT NOTIFICATION
 *
 * Sent based on real-time queue position
 * Adapts to queue speed automatically
 * Reduces waiting time and crowding
 */
export const sendSmartQueueSMS = async (
    phone: string,
    serviceName: string,
    woreda: string,
    queueNumber: string,
    estimatedWaitMin: number,
    peopleAhead: number,
    queueSpeed: string
): Promise<boolean> => {
    const message = `ተራ - Tera: Your Turn Approaching! 🎯

⏰ Estimated: ~${estimatedWaitMin} minutes
📅 Service: ${serviceName}
📍 Location: ${woreda}
🎫 Your Number: ${queueNumber}

📊 ${peopleAhead > 0 ? `${peopleAhead} ${peopleAhead === 1 ? 'person' : 'people'} ahead` : 'You\'re next!'}
${queueSpeed}

Please head over soon. Have your ID ready!`;

    return sendSMS(phone, message);
};

/**
 * Generate 6-digit OTP code
 */
export const generateOTP = (): string => {
    return Math.floor(100000 + Math.random() * 900000).toString();
};

/**
 * Send OTP verification SMS
 */
export const sendOTP = async (phone: string, otp: string): Promise<boolean> => {
    const message = `ተራ - Tera Verification

Your code: ${otp}

Valid for 5 minutes.
Don't share this code.

የማረጋገጫ ኮድዎ: ${otp}
ለ5 ደቂቃ ብቻ ይቆያል።`;

    return sendSMS(phone, message);
};

/**
 * Send booking confirmation SMS
 */
export const sendBookingConfirmation = async (
    phone: string,
    serviceName: string,
    date: string,
    queueNumber: number
): Promise<boolean> => {
    const message = `✅ Appointment Confirmed!

📅 Service: ${serviceName}
📆 Date: ${date}
🎫 Queue #${queueNumber}

Tera - Smart Queue Management`;

    return sendSMS(phone, message);
};

/**
 * Send Telegram login alert SMS.
 * Sent to the user's registered phone whenever they auto-login via Telegram initData.
 * Confirms the phone is active and serves as a security notice.
 */
export const sendTelegramLoginAlert = async (phone: string): Promise<boolean> => {
    const message = `ተራ - Tera: Telegram login confirmed.
Your account was accessed via Telegram.

ቴሌግራም ሎጊን ተረጋግጧል።
ይህ እርስዎ ካልሆኑ ድጋፍ ያግኙ።`;

    return sendSMS(phone, message);
};

export default {
    sendSMS,
    sendSmartQueueSMS,
    generateOTP,
    sendOTP,
    sendBookingConfirmation,
    sendTelegramLoginAlert
};