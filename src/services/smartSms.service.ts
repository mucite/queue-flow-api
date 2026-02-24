import Appointment from '../models/Appointment.js';
import Service from '../models/Service.js';

/**
 * Smart SMS Service - Queue-based notification timing
 *
 * Simple, MongoDB-optimized approach:
 * 1. Count people ahead in queue
 * 2. Calculate estimated wait time using service config
 * 3. Send SMS when wait time is optimal (30-45 min)
 */

const SMART_SMS_MIN_WAIT = parseInt(process.env.SMART_SMS_MIN_WAIT || '30'); // minutes
const SMART_SMS_MAX_WAIT = parseInt(process.env.SMART_SMS_MAX_WAIT || '45'); // minutes
const FALLBACK_HOURS = parseInt(process.env.SMART_SMS_FALLBACK_HOURS || '2'); // hours

interface QueueAnalysis {
    shouldSend: boolean;
    estimatedWaitMin: number;
    peopleAhead: number;
    reason: string;
}

/**
 * Calculate estimated wait time and decide if SMS should be sent
 */
export const analyzeQueuePosition = async (
    appointmentId: string
): Promise<QueueAnalysis | null> => {
    try {
        const appointment = await Appointment.findById(appointmentId);
        if (!appointment || !['WAITING', 'SCHEDULED'].includes(appointment.status)) {
            return null;
        }

        // Already sent smart SMS?
        if (appointment.smartSmsSent) {
            return {
                shouldSend: false,
                estimatedWaitMin: 0,
                peopleAhead: 0,
                reason: 'SMS already sent'
            };
        }

        const service = await Service.findById(appointment.serviceId);
        if (!service) {
            return null;
        }

        // Count people ahead in queue (single MongoDB query - optimized!)
        const datePart = appointment.appointmentDate.split('T')[0];
        const dayStart = `${datePart}T00:00:00.000Z`;
        const dayEnd = `${datePart}T23:59:59.999Z`;

        const peopleAhead = await Appointment.countDocuments({
            serviceId: appointment.serviceId,
            appointmentDate: { $gte: dayStart, $lt: dayEnd },
            queueNumber: { $lt: appointment.queueNumber },
            status: { $in: ['WAITING', 'SERVING', 'SCHEDULED'] }
        });

        // Calculate estimated wait time
        const deskCount = service.deskCount || 1;
        const slotInterval = service.slotInterval || 30; // minutes per customer
        const estimatedWaitMin = (peopleAhead / deskCount) * slotInterval;

        // Decision logic: Send when wait time is in optimal range
        const shouldSend = estimatedWaitMin >= SMART_SMS_MIN_WAIT &&
                          estimatedWaitMin <= SMART_SMS_MAX_WAIT;

        let reason = '';
        if (shouldSend) {
            reason = `Optimal timing: ~${Math.round(estimatedWaitMin)} min away`;
        } else if (estimatedWaitMin < SMART_SMS_MIN_WAIT) {
            reason = `Too soon: ${Math.round(estimatedWaitMin)} min < ${SMART_SMS_MIN_WAIT} min`;
        } else {
            reason = `Too far: ${Math.round(estimatedWaitMin)} min > ${SMART_SMS_MAX_WAIT} min`;
        }

        return {
            shouldSend,
            estimatedWaitMin: Math.round(estimatedWaitMin),
            peopleAhead,
            reason
        };
    } catch (error: any) {
        console.error('[Smart SMS] Analysis error:', error.message);
        return null;
    }
};

/**
 * Get queue velocity indicator for SMS message
 */
export const getQueueSpeed = (peopleAhead: number, estimatedWaitMin: number, lang: 'am' | 'en' = 'am'): string => {
    if (peopleAhead === 0) {
        return lang === 'en' ? '🚀 You are next!' : '🚀 እርስዎ ቀጣይ ናቸው!';
    }

    if (peopleAhead === 1) {
        return lang === 'en' ? '⚡ Only 1 person ahead' : '⚡ 1 ሰው ብቻ ቀድሞዎታል';
    }

    // Calculate speed based on minutes per person
    const minutesPerPerson = peopleAhead > 0 ? estimatedWaitMin / peopleAhead : 30;

    if (minutesPerPerson < 20) {
        return lang === 'en' ? '🚀 The queue is moving fast!' : '🚀 ተራው በፍጥነት እየሄደ ነው!';
    } else if (minutesPerPerson < 40) {
        return lang === 'en' ? '⚡ The queue is moving slowly' : '⚡ ተራው ቀስ ብሎ እየሄደ ነው';
    } else {
        return lang === 'en' ? '🐢 The queue is moving very slowly' : '🐢 ተራው በዝግታ እየሄደ ነው';
    }
};

/**
 * Format queue position message
 */
export const formatQueuePosition = (
    peopleAhead: number,
    estimatedWaitMin: number
): string => {
    if (peopleAhead === 0) {
        return 'You\'re next in line!';
    }

    const plural = peopleAhead === 1 ? 'person' : 'people';
    return `${peopleAhead} ${plural} ahead • ~${estimatedWaitMin} min wait`;
};

export default {
    analyzeQueuePosition,
    getQueueSpeed,
    formatQueuePosition
};