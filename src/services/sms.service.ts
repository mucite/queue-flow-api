import axios from 'axios';

// AfroMessage API Configuration
const AFROMESSAGE_API_URL = process.env.AFROMESSAGE_API_URL || 'https://api.afromessage.com';
const AFROMESSAGE_API_KEY = process.env.AFROMESSAGE_API_KEY || '';
const AFROMESSAGE_SENDER_ID = process.env.AFROMESSAGE_SENDER_ID || 'Easymaz';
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

        // Check if response is successful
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
 * 2-HOUR REMINDER SMS ⭐ THE ESSENTIAL FEATURE
 *
 * Sent automatically 2 hours before appointment
 * Gives customers time to prepare and travel
 * Reduces no-shows dramatically
 *
 * Note: Window/desk number is NOT included because it's only assigned when staff serves
 */
export const send2HourReminderSMS = async (
    phone: string,
    serviceName: string,
    woreda: string,
    queueNumber: string,
    appointmentTime: string
): Promise<boolean> => {
    const message = `ተራ - Tera: Appointment Reminder

⏰ In 2 hours: ${appointmentTime}
📅 Service: ${serviceName}
📍 Location: ${woreda}
🎫 Your Ticket: ${queueNumber}

Please have your Fayda ID ready. See you soon!`;

    return sendSMS(phone, message);
};

/**
 * SMART QUEUE SMS ⭐ NEW FEATURE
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

Please head over soon. Have your Fayda ID ready!`;

    return sendSMS(phone, message);
};

export default {
    sendSMS,
    send2HourReminderSMS,
    sendSmartQueueSMS
};