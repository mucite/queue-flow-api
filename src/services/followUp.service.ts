import Appointment from '../models/Appointment.js';
import { sendTelegramMessage } from './telegram.service.js';
import { fitOneSms, sendSMS } from './sms.service.js';
import { canSendConfirmationSms, canSendReminderSms } from './subscription.service.js';
import { formatEthiopianDateForSMS, formatEthiopianTimeForSMS } from '../utils/ethiopianDate.js';
import { formatTicket } from '../utils/ticket.js';

type Kind = 'booked' | 'reminder';

/**
 * Tells the patient about a follow-up the doctor booked: once when it is
 * booked, and again the evening before. Telegram first, since it is free;
 * SMS only where the clinic's plan pays for that kind of message.
 * Returns how it went out; 'NONE' when there is no way to reach the patient
 * (no Telegram, and the plan has no SMS for it); null when a send failed and
 * is worth trying again.
 */
export const notifyFollowUp = async (appointmentId: unknown, kind: Kind): Promise<'TELEGRAM' | 'SMS' | 'NONE' | null> => {
    const a: any = await Appointment.findById(appointmentId)
        .populate('userId', 'phone telegramChatId preferredLanguage')
        .populate('serviceId', 'name providerName providerUserId')
        .lean();
    const user = a?.userId;
    const service = a?.serviceId;
    if (!user || !service) return 'NONE';

    const lang: 'am' | 'en' = user.preferredLanguage === 'en' ? 'en' : 'am';
    const date = formatEthiopianDateForSMS(a.appointmentDate);
    const time = a.appointmentTime ? formatEthiopianTimeForSMS(a.appointmentTime, lang) : '';
    const n = formatTicket(a.queueNumber);
    const clinic = service.providerName || service.name;
    const who = a.patientName ? `${a.patientName}: ` : '';

    let telegramFailed = false;
    if (user.telegramChatId) {
        const lines = kind === 'booked'
            ? (lang === 'am'
                ? [`🗓️ <b>የክትትል ቀጠሮ ተይዟል</b>`, '', `${who}${clinic} · ${service.name}`, `📅 ${date}${time ? ` · ${time}` : ''}`, `🎫 ቁጥር <b>${n}</b>`]
                : [`🗓️ <b>Follow-up booked</b>`, '', `${who}${clinic} · ${service.name}`, `📅 ${date}${time ? ` · ${time}` : ''}`, `🎫 Number <b>${n}</b>`])
            : (lang === 'am'
                ? [`⏰ <b>ነገ ቀጠሮ አለዎት</b>`, '', `${who}${clinic} · ${service.name}`, `📅 ${date}${time ? ` · ${time}` : ''}`, `🎫 ቁጥር <b>${n}</b>`]
                : [`⏰ <b>Your visit is tomorrow</b>`, '', `${who}${clinic} · ${service.name}`, `📅 ${date}${time ? ` · ${time}` : ''}`, `🎫 Number <b>${n}</b>`]);
        if (await sendTelegramMessage(user.telegramChatId, lines.join('\n'), 'HTML')) return 'TELEGRAM';
        telegramFailed = true;
    }

    const allowed = Boolean(user.phone && service.providerUserId) && (kind === 'booked'
        ? await canSendConfirmationSms(String(service.providerUserId))
        : await canSendReminderSms(String(service.providerUserId)));
    if (!allowed) return telegramFailed ? null : 'NONE';

    // One SMS part, so Amharic stays under 70 characters
    const build = kind === 'booked'
        ? (lang === 'am'
            ? (name: string) => `ተራ: የክትትል ቀጠሮ\n${name}\n${date} · ቁጥር ${n}`
            : (name: string) => `Tera Queue: follow-up booked\n${name}\n${date} - No. ${n}`)
        : (lang === 'am'
            ? (name: string) => `ተራ: ነገ ቀጠሮ አለዎት\n${name}\n${date} · ቁጥር ${n}`
            : (name: string) => `Tera Queue: your visit is tomorrow\n${name}\n${date} - No. ${n}`);
    const sent = await sendSMS(user.phone, fitOneSms(build, clinic), kind === 'booked' ? 'follow-up-booked' : 'follow-up-reminder');
    return sent ? 'SMS' : null;
};
