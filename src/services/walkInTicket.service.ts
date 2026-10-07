import Appointment from '../models/Appointment.js';
import AppointmentSlot from '../models/AppointmentSlot.js';
import { nextTicketNumber } from './ticket.service.js';
import { canCreateAppointment, getActiveSubscription, isSubscriptionActive } from './subscription.service.js';
import { cacheService } from './cache.service.js';
import { sendToUser, sendToRole } from '../utils/eventBus.js';
import { sendQueueUpdate } from '../utils/publicQueueBus.js';
import { invalidateProviderCaches } from '../utils/providerQueries.js';

/*
 * Walk-in tickets: someone at the door takes a number for today, from the
 * kiosk. No name, no phone, no SMS: the paper says
 * the number and roughly when it will be called, and the TV does the rest.
 *
 * A ticket is a slot in today's schedule like any online booking, so the two
 * share the day's capacity and the online calendar sees the time as taken.
 * When no slot is left before closing, no ticket is printed: better to say so
 * at the door than to hand out a number that will not be served today.
 *
 * Nor are numbers handed out for hours ahead: someone taking a pile of early
 * numbers at opening to sell to the people behind them would otherwise empty
 * the day. A ticket is for roughly the next two hours; past that the kiosk
 * says when to come back.
 */

const TZ = 'Africa/Addis_Ababa';
const ACTIVE = ['SCHEDULED', 'WAITING', 'SERVING'] as const;
// How far ahead of now a kiosk ticket may be called
const MAX_AHEAD_MIN = 120;

export type TicketRefusal =
    | 'KIOSK_DISABLED'   // the business switched kiosk tickets off for this service
    | 'UNAVAILABLE'      // service not active, subscription lapsed or monthly limit hit
    | 'CLOSED_TODAY'     // not a working day
    | 'DAY_FULL'         // no slot left before closing
    | 'QUOTA_REACHED'    // the service's own daily kiosk-ticket limit
    | 'COME_BACK_LATER'; // the next free time is too far ahead; see retryAt

export interface TicketEstimate {
    ok: true;
    at: Date;            // roughly when the number will be called
    time: string;        // same, HH:MM in Addis Ababa
    ahead: number;       // people in line before this ticket
}

export interface IssuedTicket extends TicketEstimate {
    appointmentId: string;
    queueNumber: number;
}

type Refused = { ok: false; reason: TicketRefusal; retryAt?: string };

const addisDay = (d: Date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);

const minuteOfDay = (d: Date) => {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
    const h = Number(parts.find(p => p.type === 'hour')?.value ?? 0) % 24;
    const m = Number(parts.find(p => p.type === 'minute')?.value ?? 0);
    return h * 60 + m;
};

const parseHHMM = (s: string | undefined, fallback: number) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(s ?? '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
};

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

const dayBounds = (day: string) => ({
    start: new Date(`${day}T00:00:00.000+03:00`).toISOString(),
    end: new Date(`${day}T23:59:59.999+03:00`).toISOString(),
});

/**
 * Whether a ticket can be printed for this service right now, and if so the
 * time it would carry. Reads only; the kiosk uses it to grey out a service
 * before anyone taps it.
 */
export const estimateWalkIn = async (service: any): Promise<TicketEstimate | Refused> => {
    if (!service || service.deletedAt || service.status !== 'ACTIVE' || service.isActive === false) return { ok: false, reason: 'UNAVAILABLE' };
    if (service.walkInBookingEnabled === false) return { ok: false, reason: 'KIOSK_DISABLED' };

    const now = new Date();
    const day = addisDay(now);
    const weekday = new Date(`${day}T12:00:00.000+03:00`).getUTCDay();
    const openDays: number[] = Array.isArray(service.availableDays) && service.availableDays.length > 0 ? service.availableDays : [1, 2, 3, 4, 5, 6];
    if (!openDays.includes(weekday)) return { ok: false, reason: 'CLOSED_TODAY' };

    const { start, end } = dayBounds(day);

    const quota = typeof service.maxWalkInsPerDay === 'number' && service.maxWalkInsPerDay > 0 ? service.maxWalkInsPerDay : 0;
    if (quota > 0) {
        const issued = await Appointment.countDocuments({
            serviceId: service._id,
            bookingType: 'WALK_IN',
            appointmentDate: { $gte: start, $lte: end },
            status: { $ne: 'CANCELLED' },
        });
        if (issued >= quota) return { ok: false, reason: 'QUOTA_REACHED' };
    }

    const openAt = parseHHMM(service.startTime, 8 * 60);
    const closeAt = parseHHMM(service.endTime, 17 * 60);
    const interval = Math.max(1, Number(service.slotInterval) || 30);
    const desks = Math.max(1, Number(service.deskCount) || 1);
    const breaks = (service.breakPeriods ?? [])
        .filter((b: any) => !b.daysOfWeek?.length || b.daysOfWeek.includes(weekday))
        .map((b: any) => [parseHHMM(b.startTime, -1), parseHHMM(b.endTime, -1)] as const)
        .filter(([s, e]: readonly [number, number]) => s >= 0 && e > s);
    const inBreak = (min: number) => breaks.some(([s, e]: readonly [number, number]) => min >= s && min < e);

    const line = await Appointment.find({
        serviceId: service._id,
        appointmentDate: { $gte: start, $lte: end },
        status: { $in: ACTIVE },
    }).select('appointmentDate status onHoldSince bookingType').lean();

    const nowMin = minuteOfDay(now);
    const times = line.map(a => ({ min: minuteOfDay(new Date(a.appointmentDate)), a }));

    // Anyone already overdue and still waiting is ahead of a new ticket, and
    // the desks need time to get through them first
    const backlog = times.filter(({ min, a }) => a.status === 'WAITING' && !a.onHoldSince && min < nowMin).length;
    // First come, first served among walk-ins: a gap left by someone who
    // finished early never puts a newcomer ahead of people already waiting
    const lastTicket = Math.max(-1, ...times.filter(({ a }) => a.bookingType === 'WALK_IN').map(({ min }) => min));
    const earliest = Math.max(Math.max(nowMin, openAt) + Math.ceil(backlog / desks) * interval, lastTicket);

    for (let slot = openAt; slot < closeAt; slot += interval) {
        if (slot + interval <= earliest || inBreak(slot)) continue;
        const taken = times.filter(({ min }) => min >= slot && min < slot + interval).length;
        if (taken >= desks) continue;

        // Within the current window, now rather than its start; rounded to
        // five minutes so the paper reads like a time a person would say.
        // Rounding past the window hands over to the next one.
        const at = Math.ceil(Math.max(slot, earliest) / 5) * 5;
        if (at >= slot + interval) continue;
        if (at >= closeAt) break;
        if (at - nowMin > MAX_AHEAD_MIN) {
            return { ok: false, reason: 'COME_BACK_LATER', retryAt: hhmm(Math.ceil((at - MAX_AHEAD_MIN) / 5) * 5) };
        }

        const ahead = times.filter(({ min, a }) => a.status === 'WAITING' && !a.onHoldSince && min <= at).length;
        return { ok: true, at: new Date(`${day}T${hhmm(at)}:00.000+03:00`), time: hhmm(at), ahead };
    }
    return { ok: false, reason: 'DAY_FULL' };
};

// Two kiosks pressed at the same moment must not get the same slot. One API
// process serves the queue, so a per-service chain in memory is enough.
const chains = new Map<string, Promise<unknown>>();
const serialised = <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const run = (chains.get(key) ?? Promise.resolve()).then(task, task);
    const tail = run.catch(() => undefined);
    chains.set(key, tail);
    void tail.then(() => { if (chains.get(key) === tail) chains.delete(key); });
    return run;
};

/**
 * Print a ticket: next number for the business, a slot today, WAITING at once.
 */
export const issueWalkInTicket = (service: any): Promise<IssuedTicket | Refused> =>
    serialised(String(service._id), async () => {
        const estimate = await estimateWalkIn(service);
        if (!estimate.ok) return estimate;

        const providerId = service.providerUserId ? String(service.providerUserId) : '';
        if (!providerId) return { ok: false, reason: 'UNAVAILABLE' };
        const [sub, tier] = await Promise.all([getActiveSubscription(providerId), canCreateAppointment(providerId)]);
        if (!isSubscriptionActive(sub) || !tier.allowed) return { ok: false, reason: 'UNAVAILABLE' };

        const day = addisDay();
        const queueNumber = await nextTicketNumber(providerId, day);
        const appointment = await Appointment.create({
            serviceId: service._id,
            appointmentDate: estimate.at.toISOString(),
            appointmentTime: estimate.time,
            queueNumber,
            status: 'WAITING',
            bookingType: 'WALK_IN',
            providerName: service.providerName,
            subCity: service.subCity,
            woreda: service.woreda,
            slotInterval: service.slotInterval || 30,
            // Nobody to message: keep the reminder jobs from picking it up
            sms2HourReminderSent: true,
            smartSmsSent: true,
        });

        // Same day counter online bookings check, so they see the capacity used
        await AppointmentSlot.findOneAndUpdate(
            { serviceId: service._id, appointmentDate: new Date(`${day}T00:00:00.000+03:00`).toISOString() },
            { $inc: { bookedCount: 1 }, $setOnInsert: { capacity: service.dailyCapacity ?? 0, createdAt: new Date() } },
            { upsert: true }
        ).catch(err => console.error('[WalkIn] slot counter:', err.message));

        await Promise.all([
            cacheService.resetCapacity(String(service._id), day),
            cacheService.invalidateAvailability(String(service._id), day),
        ]).catch(() => undefined);
        void invalidateProviderCaches(providerId).catch(() => undefined);

        const event = { appointmentId: appointment._id, serviceId: String(service._id), queueNumber, walkIn: true };
        sendQueueUpdate(String(service._id));
        sendToUser(providerId, 'provider-appointment-created', event);
        sendToRole('STAFF', 'provider-appointment-created', event);

        return { ...estimate, appointmentId: String(appointment._id), queueNumber };
    });
