import axios from 'axios';

const AFROMESSAGE_API_URL = process.env.AFROMESSAGE_API_URL || 'https://api.afromessage.com';
const AFROMESSAGE_API_KEY = process.env.AFROMESSAGE_API_KEY || '';
const AFROMESSAGE_SENDER_ID = process.env.AFROMESSAGE_SENDER_ID || '';
const SMS_ENABLED = process.env.SMS_ENABLED === 'true';

// GSM-7 covers plain English. Anything else (Amharic, an emoji) is sent as
// UCS-2, which fits 70 characters in one SMS instead of 160, and 67 per part
// once a message is split. The gateway bills per part.
const GSM7 = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;

/** How many billed SMS parts a message is. */
export const smsParts = (message: string): number => {
    const unicode = !GSM7.test(message);
    const length = [...message].length;
    const single = unicode ? 70 : 160;
    const part = unicode ? 67 : 153;
    return length <= single ? 1 : Math.ceil(length / part);
};

/**
 * Builds a message around a service name, shortening the name until the whole
 * message is one SMS. A long name ("Pediatrics OPD - Dr. Hana Bekele") pushed
 * Amharic confirmations into two parts, doubling their cost for a word the
 * customer already knows.
 */
export const fitOneSms = (build: (serviceName: string) => string, serviceName: string): string => {
    const chars = [...serviceName];
    let message = build(serviceName);
    for (let keep = chars.length - 1; smsParts(message) > 1 && keep >= 6; keep--) {
        message = build(chars.slice(0, keep).join('').trimEnd() + '…');
    }
    return message;
};

/**
 * Send SMS via AfroMessage API
 */
export const sendSMS = async (to: string, message: string, context?: string): Promise<boolean> => {
    // The part count goes in every log line, so SMS spend can be read off the logs
    const tag = `[SMS${context ? ':' + context : ''}·${smsParts(message)}p]`;

    // Walk-ins without a phone have a placeholder in place of a number
    if (!/^(\+?251|0)?[79]\d{8}$/.test(to.replace(/\s/g, ''))) {
        console.log(`${tag} Not a phone number (${to}) — skipping`);
        return false;
    }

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

    try {
        const qs = new URLSearchParams({
            ...(AFROMESSAGE_SENDER_ID ? { sender: AFROMESSAGE_SENDER_ID } : {}),
            to: normalizedPhone,
            message,
        });
        const response = await axios.get(`${AFROMESSAGE_API_URL}/api/send?${qs.toString()}`,
            {
                headers: {
                    'Authorization': `Bearer ${AFROMESSAGE_API_KEY}`,
                    'Content-Type': 'application/json',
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
        // Same encoding trap as the confirmation, and this one ran to three
        // segments. Location and queue-speed are dropped: the customer chose the
        // branch and can see the pace when they arrive, so neither justified a
        // segment of its own.
        am: (name: string) => `ተራ: ተርዎ ቀርቧል
${name}
ተራ ቁጥር ${queueNumber} · ~${estimatedWaitMin}ደቂቃ · ${aheadAm}`,
        en: (name: string) => `Tera Queue: your turn is near
${name}
Queue no. ${queueNumber} - approx ${estimatedWaitMin}min - ${aheadEn}`,
    };

    return sendSMS(phone, fitOneSms(messages[lang], serviceName), 'smart-queue');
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
        // Kept short and emoji-free. A single emoji forces the whole message
        // out of GSM-7 and into UCS-2, which cuts the per-segment allowance from
        // 160 characters to 70 — so one decorative character doubled the cost of
        // every English message. Amharic is UCS-2 regardless of script, so the
        // saving there comes from staying under 70 characters.
        am: (name: string) => `ተራ: ቀጠሮ ተረጋግጧል
${name}
${date} · ተራ ቁጥር ${queueNumber}`,
        en: (name: string) => `Tera Queue: booking confirmed
${name}
${date} - Queue no. ${queueNumber}`,
    };

    return sendSMS(phone, fitOneSms(messages[lang], serviceName), 'booking-confirm');
};
