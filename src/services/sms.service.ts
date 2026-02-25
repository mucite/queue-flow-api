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
export const sendSMS = async (to: string, message: string, context?: string): Promise<boolean> => {
    const tag = context ? `[SMS:${context}]` : '[SMS]';

    if (!SMS_ENABLED) {
        console.log(`${tag} SMS_ENABLED=false — skipping send to ${to}`);
        return false;
    }

    if (!AFROMESSAGE_API_KEY) {
        console.error(`${tag} AFROMESSAGE_API_KEY is not set — cannot send SMS`);
        return false;
    }

    if (!AFROMESSAGE_SENDER_ID) {
        console.error(`${tag} AFROMESSAGE_SENDER_ID is not set — cannot send SMS`);
        return false;
    }

    // Normalize to E.164 (+251...)
    let normalizedPhone = to.trim();
    if (normalizedPhone.startsWith('0')) {
        normalizedPhone = '+251' + normalizedPhone.substring(1);
    } else if (normalizedPhone.startsWith('9')) {
        normalizedPhone = '+251' + normalizedPhone;
    } else if (normalizedPhone.startsWith('251') && !normalizedPhone.startsWith('+')) {
        normalizedPhone = '+' + normalizedPhone;
    }

    console.log(`${tag} Sending to ${normalizedPhone} (sender: "${AFROMESSAGE_SENDER_ID || 'default'}')`);

    try {
        const response = await axios.get<AfroMessageResponse>(
            `${AFROMESSAGE_API_URL}/api/send`,
            {
                params: {
                    ...(AFROMESSAGE_SENDER_ID ? { sender: AFROMESSAGE_SENDER_ID } : {}),
                    to: normalizedPhone,
                    message,
                },
                headers: {
                    'Authorization': `Bearer ${AFROMESSAGE_API_KEY}`,
                    'Accept': 'application/json',
                },
                timeout: 15000,
            }
        );

        if (response.data.acknowledge === 'success') {
            console.log(`${tag} Delivered to ${normalizedPhone}`);
            return true;
        }

        // API returned 200 but acknowledge !== 'success'
        console.error(`${tag} API rejected — acknowledge: "${response.data.acknowledge}", to: ${normalizedPhone}`);
        if (response.data.response?.errors?.length) {
            console.error(`${tag} API errors:`, response.data.response.errors);
        } else {
            console.error(`${tag} Full response:`, JSON.stringify(response.data));
        }
        return false;

    } catch (error: any) {
        if (error.code === 'ECONNABORTED' || error.message?.includes('timeout')) {
            console.error(`${tag} Request timed out sending to ${normalizedPhone}`);
        } else if (error.response) {
            // AfroMessage returned a non-2xx status
            console.error(`${tag} HTTP ${error.response.status} from AfroMessage, to: ${normalizedPhone}`);
            console.error(`${tag} Response body:`, JSON.stringify(error.response.data));
        } else if (error.request) {
            // Request sent but no response received (network issue)
            console.error(`${tag} No response from AfroMessage (network error), to: ${normalizedPhone}`);
        } else {
            console.error(`${tag} Unexpected error sending to ${normalizedPhone}:`, error.message);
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
    queueSpeed: string,
    lang: 'am' | 'en' = 'am'
): Promise<boolean> => {
    const aheadAm = peopleAhead > 0
        ? `${peopleAhead} ${peopleAhead === 1 ? 'ሰው' : 'ሰዎች'} ቀድሞዎታል`
        : 'እርስዎ ቀጣይ ናቸው!';
    const aheadEn = peopleAhead > 0
        ? `${peopleAhead} ${peopleAhead === 1 ? 'person' : 'people'} ahead`
        : "You're next!";

    const messages = {
        am: `ተራ - ተርዎ እየቀረበ ነው! 🎯

⏰ የሚጠበቀው ጊዜ: ~${estimatedWaitMin} ደቂቃ
📅 አገልግሎት: ${serviceName}
📍 አካባቢ: ${woreda}
🎫 ተራ ቁጥርዎ: ${queueNumber}

📊 ${aheadAm}
${queueSpeed}

ቶሎ ይምጡ። መታወቂያዎን ይዘው ይምጡ!`,
        en: `Tera Queue - Your turn is near! 🎯

⏰ Estimated wait: ~${estimatedWaitMin} min
📅 Service: ${serviceName}
📍 Location: ${woreda}
🎫 Your queue number: ${queueNumber}

📊 ${aheadEn}
${queueSpeed}

Please come now. Bring your ID.`,
    };

    return sendSMS(phone, messages[lang], 'smart-queue');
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
export const sendOTP = async (phone: string, otp: string, lang: 'am' | 'en' = 'am'): Promise<boolean> => {
    const messages = {
        am: `ተራ - ማረጋገጫ

የማረጋገጫ ኮድዎ: ${otp}

ለ5 ደቂቃ ብቻ ይቆያል።
ኮዱን ለሌሎች አያጋሩ።`,
        en: `Tera Queue - Verification

Your verification code: ${otp}

Valid for 5 minutes only.
Do not share this code.`,
    };

    return sendSMS(phone, messages[lang], 'otp');
};

/**
 * Send booking confirmation SMS
 */
export const sendBookingConfirmation = async (
    phone: string,
    serviceName: string,
    date: string,
    queueNumber: number,
    lang: 'am' | 'en' = 'am'
): Promise<boolean> => {
    const messages = {
        am: `✅ ቀጠሮዎ ተረጋግጧል!

📅 አገልግሎት: ${serviceName}
📆 ቀን: ${date}
🎫 ተራ ቁጥር: #${queueNumber}

ተራ - ብልህ የተራ አስተዳደር`,
        en: `✅ Appointment Confirmed!

📅 Service: ${serviceName}
📆 Date: ${date}
🎫 Queue Number: #${queueNumber}

Tera Queue - Smart Queue Management`,
    };

    return sendSMS(phone, messages[lang], 'booking-confirm');
};

export default {
    sendSMS,
    sendSmartQueueSMS,
    generateOTP,
    sendOTP,
    sendBookingConfirmation
};