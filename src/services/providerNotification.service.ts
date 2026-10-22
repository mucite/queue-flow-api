import { Types } from 'mongoose';
import User from '../models/User.js';
import Service from '../models/Service.js';
import { sendSMS } from './sms.service.js';
import { sendTelegramMessage } from './telegram.service.js';

type DecisionKind = 'APPROVED' | 'DECLINED';
type DecisionChannel = 'TELEGRAM' | 'SMS' | 'COVERED';

/** Give up after this many attempts so a dead phone number stops costing sends. */
export const MAX_NOTIFY_ATTEMPTS = 6;

/** Decisions older than this are no longer worth announcing. */
export const NOTIFY_WINDOW_DAYS = 7;

/**
 * Telegram parses HTML, and the decline reason is free text an admin typed.
 * An unescaped '<' makes sendMessage fail with a parse error, which would look
 * like a delivery failure and burn retries.
 */
const escapeHtml = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** SMS is billed per segment; a long reason is trimmed rather than split. */
const truncate = (value: string, max: number) =>
    value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;

type Lang = 'am' | 'en';

const LOGIN_URL = 'https://teraye.com/business/login';

const buildMessages = (kind: DecisionKind, lang: Lang, reason?: string) => {
    if (kind === 'APPROVED') {
        // Approval is not the finish line: the provider still has to sign in and
        // pay for the tier they picked at registration before the service goes
        // live, so the message spells out that step rather than just saying yes.
        return {
            telegram: lang === 'am'
                ? `✅ <b>ተፈቅዷል!</b>\n\nየአገልግሎት ማመልከቻዎ ጸድቋል፣ መለያዎ አሁን ንቁ ነው።\n\n<b>ቀጣይ ደረጃ:</b>\n1️⃣ ${LOGIN_URL} ላይ በስልክ ቁጥርዎ ይግቡ\n2️⃣ \"እቅድ ያንቁ\" የሚለውን ይምረጡ እና እቅድዎን ይክፈሉ\n3️⃣ ከክፍያ በኋላ አገልግሎትዎ ለደንበኞች ይታያል`
                : `✅ <b>Approved!</b>\n\nYour service application is approved and your account is active.\n\n<b>Next step:</b>\n1️⃣ Sign in with your phone number at ${LOGIN_URL}\n2️⃣ Open <b>Activate plan</b> and pay for your tier\n3️⃣ Once paid, your service goes live for customers`,
            // No emoji: one forces the English text out of GSM-7 and into three
            // SMS parts. The Amharic is cut to fit one part (70 characters).
            sms: lang === 'am'
                ? `ተራዬ: ተፈቅዷል። ${LOGIN_URL} ገብተው እቅድዎን ይክፈሉ።`
                : `Teraye: approved! Sign in at ${LOGIN_URL} and pay for your plan. Your service goes live once paid.`,
            // Telegram can carry the step as a tap instead of a copied URL.
            replyMarkup: {
                inline_keyboard: [[{
                    text: lang === 'am' ? 'እቅድ ያንቁ' : 'Activate plan',
                    url: LOGIN_URL
                }]]
            } as Record<string, unknown>
        };
    }

    const plainReason = (reason || '').trim();
    if (lang === 'am') {
        return {
            telegram: `❌ <b>ምዝገባዎ አልተፈቀደም።</b>\n\nምክንያት: ${escapeHtml(plainReason || 'ምክንያት አልተገለጸም')}\n\nመረጃዎን አስተካክለው teraye.com ላይ በድጋሚ ያስገቡ።`,
            sms: truncate(`ተራዬ: ምዝገባዎ አልተፈቀደም። ምክንያት: ${plainReason || 'ምክንያት አልተገለጸም'}. teraye.com ላይ በድጋሚ ያስገቡ።`, 300),
            replyMarkup: undefined
        };
    }
    return {
        telegram: `❌ <b>Your registration was declined.</b>\n\nReason: ${escapeHtml(plainReason || 'No reason provided')}\n\nFix the details and re-submit at teraye.com.`,
        sms: truncate(`Teraye: your registration was declined. Reason: ${plainReason || 'No reason provided'}. Re-submit at teraye.com.`, 300),
        replyMarkup: undefined
    };
};

interface NotifyResult {
    delivered: boolean;
    channel?: DecisionChannel;
    error?: string;
}

/**
 * Tell a provider that their service was approved or declined.
 *
 * Telegram first because it is free and instant, SMS when there is no linked
 * chat or Telegram refuses the message. The outcome is written back onto the
 * Service so an undelivered decision is a queryable row rather than a lost log
 * line — see providerNotifyRetry.job.
 */
export const notifyProviderDecision = async (opts: {
    serviceId: Types.ObjectId | string;
    providerUserId: Types.ObjectId | string;
    kind: DecisionKind;
    reason?: string;
}): Promise<NotifyResult> => {
    const { serviceId, providerUserId, kind, reason } = opts;
    const context = kind === 'APPROVED' ? 'provider-approval' : 'provider-decline';

    const provider = await User.findById(providerUserId)
        .select('telegramChatId phone preferredLanguage')
        .lean();

    const recordAttempt = async (result: NotifyResult) => {
        await Service.updateOne(
            { _id: serviceId },
            {
                $set: {
                    'decisionNotify.lastAttemptAt': new Date(),
                    ...(result.delivered
                        ? { 'decisionNotify.notifiedAt': new Date(), 'decisionNotify.channel': result.channel, 'decisionNotify.lastError': null }
                        : { 'decisionNotify.lastError': result.error || 'unknown' })
                },
                $inc: { 'decisionNotify.attempts': 1 }
            }
        );
        return result;
    };

    if (!provider) {
        return recordAttempt({ delivered: false, error: 'provider user not found' });
    }

    // One approval message per business, however many services are approved.
    // The first service to claim the provider sends it (and keeps the claim,
    // so the retry job can resend that same one if it fails); every other
    // service is recorded as covered. Atomic, so approving four services in a
    // row still sends once. Declines stay per service: each has its own reason.
    if (kind === 'APPROVED') {
        // Businesses approved before this rule have no claim yet, only the
        // services that were told; those count as having had the message
        const toldBefore = await Service.exists({
            providerUserId,
            _id: { $ne: serviceId },
            'decisionNotify.kind': 'APPROVED',
            'decisionNotify.channel': { $in: ['TELEGRAM', 'SMS'] },
            'decisionNotify.notifiedAt': { $ne: null },
        });
        if (toldBefore) return recordAttempt({ delivered: true, channel: 'COVERED' });

        const claimed = await User.findOneAndUpdate(
            { _id: providerUserId, approvalNoticeServiceId: { $in: [null, serviceId] } },
            { $set: { approvalNoticeServiceId: serviceId } },
            { returnDocument: 'after' }
        ).select('_id').lean();
        if (!claimed) return recordAttempt({ delivered: true, channel: 'COVERED' });
    }

    const lang: Lang = (provider as any).preferredLanguage === 'en' ? 'en' : 'am';
    const messages = buildMessages(kind, lang, reason);
    const chatId = (provider as any).telegramChatId;
    const phone = (provider as any).phone;

    if (chatId) {
        const sent = await sendTelegramMessage(chatId, messages.telegram, 'HTML', messages.replyMarkup);
        if (sent) return recordAttempt({ delivered: true, channel: 'TELEGRAM' });
        console.warn(`[${context}] Telegram failed for service ${serviceId}, falling back to SMS`);
    }

    if (!phone) {
        return recordAttempt({ delivered: false, error: 'no telegram chat and no phone' });
    }

    const sent = await sendSMS(phone, messages.sms, context);
    if (sent) return recordAttempt({ delivered: true, channel: 'SMS' });

    return recordAttempt({ delivered: false, error: 'telegram unavailable and SMS send failed' });
};

/**
 * Stamp the decision itself, separately from delivery. Written in the same
 * request that flips the status, so a crash before the send still leaves a row
 * the retry job can find.
 */
export const recordDecision = async (
    serviceId: Types.ObjectId | string,
    kind: DecisionKind,
    reason?: string
) => {
    await Service.updateOne(
        { _id: serviceId },
        {
            $set: {
                decisionNotify: {
                    kind,
                    decidedAt: new Date(),
                    attempts: 0,
                    ...(reason ? { reason: String(reason).trim() } : {})
                }
            }
        }
    );
};

/**
 * Tell a new applicant their registration arrived and is waiting on an admin.
 *
 * Telegram only, no SMS fallback. A brand-new applicant usually has not linked
 * Telegram yet (linking needs a login, and a pending provider cannot log in),
 * so this mostly sends nothing; the status page already says the application
 * is pending. The approve/decline decision that follows keeps its SMS.
 */
export const notifyProviderApplicationReceived = async (providerUserId: Types.ObjectId | string): Promise<NotifyResult> => {
    const provider = await User.findById(providerUserId)
        .select('telegramChatId preferredLanguage businessName')
        .lean();
    if (!provider) return { delivered: false, error: 'provider user not found' };

    const lang: Lang = (provider as any).preferredLanguage === 'en' ? 'en' : 'am';
    const name = String((provider as any).businessName || '').trim();
    const chatId = (provider as any).telegramChatId;

    const telegram = lang === 'am'
        ? `⏳ <b>ማመልከቻዎ ደርሷል</b>\n\n${name ? `${escapeHtml(name)} — ` : ''}የምዝገባ ማመልከቻዎ በአስተዳዳሪ እየታየ ነው። ሲጸድቅ ወይም ሲመለስ እናሳውቅዎታለን።`
        : `⏳ <b>Application received</b>\n\n${name ? `${escapeHtml(name)} — ` : ''}your registration is pending admin review. We will message you once it is approved or declined.`;

    if (!chatId) return { delivered: false, error: 'no telegram chat' };
    const sent = await sendTelegramMessage(chatId, telegram, 'HTML');
    return sent ? { delivered: true, channel: 'TELEGRAM' } : { delivered: false, error: 'telegram send failed' };
};
