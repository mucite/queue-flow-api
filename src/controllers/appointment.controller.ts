import { Request, Response } from 'express';
import Appointment from '../models/Appointment.js';
import Service from '../models/Service.js';
import User from '../models/User.js';
import AppointmentSlot from '../models/AppointmentSlot.js';
import mongoose from 'mongoose';
import { DEFAULT_PAGE_LIMIT } from '../config/env.js';
import { sendToUser, sendToRole } from '../utils/eventBus.js';
import { sendQueueUpdate } from '../utils/publicQueueBus.js';
import { logAudit, getClientIp } from '../utils/audit.js';
import { getUserAgent, logAuditAction, validateServiceAvailability, validateAppointmentId } from '../utils/controllerHelpers.js';
import { queueService } from '../services/queue.service.js';
import { nextTicketNumber } from '../services/ticket.service.js';
import { isCustomerBlockedForProvider } from '../services/noShow.service.js';
import { canCreateAppointment, getActiveSubscription, isSubscriptionActive } from '../services/subscription.service.js';
import { invalidateProviderCaches } from '../utils/providerQueries.js';
import { cacheService } from '../services/cache.service.js';
import { normalizeEthiopianPhone } from '../utils/phoneUtils.js';
import { formatEthiopianDateForSMS, formatEthiopianTimeForSMS } from '../utils/ethiopianDate.js';
import { sendTelegramMessage } from '../services/telegram.service.js';
import { sendBookingConfirmation } from '../services/sms.service.js';
import { notifyFollowUp } from '../services/followUp.service.js';
import { canSendConfirmationSms } from '../services/subscription.service.js';
import { formatTicket } from '../utils/ticket.js';
import { callPoint, deskName } from '../config/categories.js';

interface AuthRequest extends Request { user?: any }

// `as const` keeps these as the schema's literal status union rather than
// widening to string[], which Mongoose's typed filters reject in $in.
const UNCOMPLETED_STATUSES = ['SCHEDULED', 'WAITING', 'SERVING'] as const;
const GLOBAL_ACTIVE_BOOKING_LIMIT = 5;
const WALK_IN_DAILY_CAP_PER_STAFF = 20;

const normalizeIdNumber = (raw?: string) =>
    typeof raw === 'string' ? raw.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';

const validateIdFormat = (idType: string, cleanNumber: string): string | null => {
    if (idType === 'FAYDA') {
        const digits = cleanNumber.replace(/[^0-9]/g, '');
        if (digits.length !== 12) return `Fayda ID (FAN) must be exactly 12 digits (got ${digits.length}).`;
    } else if (idType === 'PASSPORT') {
        if (!/^[A-Z0-9]{6,12}$/.test(cleanNumber)) return 'Passport number must be 6–12 letters or numbers.';
    } else {
        if (!/^[A-Z0-9]{4,20}$/.test(cleanNumber)) return 'ID number must be 4–20 letters or numbers.';
    }
    return null;
};

const PRIORITIES = ['ELDERLY', 'PREGNANT', 'DISABILITY', 'EMERGENCY'] as const;
type Priority = typeof PRIORITIES[number];

const cleanText = (raw: unknown, max: number): string | undefined => {
    if (typeof raw !== 'string') return undefined;
    const value = raw.trim().replace(/\s+/g, ' ').slice(0, max);
    return value || undefined;
};

// Matches the same person however the name was typed ("Abel" / "abel"); no
// name means the account holder themselves
const samePatient = (patientName?: string) =>
    patientName
        ? { $regex: `^${patientName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' }
        : null;

/**
 * The card number a business gave this patient on an earlier visit, so the
 * card room can pull the file without asking again. Matched on the person
 * being seen, since one phone often books for a whole family.
 */
const previousCardNumber = async (userId: any, providerUserId: any, patientName?: string): Promise<string | undefined> => {
    if (!providerUserId) return undefined;
    const services = await Service.find({ providerUserId }).select('_id').lean();
    if (services.length === 0) return undefined;
    const last = await Appointment.findOne({
        userId,
        serviceId: { $in: services.map(sv => sv._id) },
        patientName: samePatient(patientName),
        cardNumber: { $exists: true, $ne: '' },
    }).sort({ createdAt: -1 }).select('cardNumber').lean();
    return last?.cardNumber;
};

// The stand-in account for this business's walk-ins who have no phone
const walkInPlaceholder = (providerUserId: any) =>
    User.findOneAndUpdate(
        { phone: `walkin-${providerUserId ?? 'none'}` },
        {
            $setOnInsert: {
                firstName: 'Walk-in',
                fatherName: '(no phone)',
                role: 'CUSTOMER',
                isAssistedUser: true,
                isWalkInPlaceholder: true,
            },
        },
        { upsert: true, returnDocument: 'after' }
    );

// The services a business user runs the queue for: a provider owns all of
// their services, staff only the ones they were assigned.
const loadProviderScope = async (userId: string, role?: string) => {
    if (role === 'PROVIDER') {
        const services = await Service.find({ providerUserId: userId, deletedAt: null }).select('_id').lean();
        if (services.length === 0) return null;
        return { serviceIds: services.map(s => s._id) };
    }
    const user = await User.findById(userId).select('assignedServiceId assignedServiceIds').lean();
    if (!user) return null;
    const serviceIds = Array.isArray(user.assignedServiceIds) && user.assignedServiceIds.length > 0
        ? user.assignedServiceIds
        : (user.assignedServiceId ? [user.assignedServiceId] : []);
    if (serviceIds.length === 0) return null;
    return { serviceIds };
};

/**
 * What reception sees when they look a customer up by phone: the card this
 * clinic gave the phone owner last time, and the family members booked on
 * the same phone, each with their own card. The clinic is the one the
 * service belongs to, or with no service picked yet, the staff member's own.
 */
export const visitHistoryForStaff = async (
    staffUserId: string,
    role: string,
    customerId: any,
    serviceId?: string
): Promise<{ cardNumber?: string; patients: Array<{ name: string; cardNumber?: string }> }> => {
    const none = { patients: [] };
    const scope = role === 'ADMIN' ? null : await loadProviderScope(staffUserId, role);
    if (role !== 'ADMIN' && !scope) return none;
    if (serviceId && scope && !scope.serviceIds.some(id => String(id) === String(serviceId))) return none;
    const lookupId = serviceId || scope?.serviceIds[0];
    if (!lookupId) return none;
    const service = await Service.findById(lookupId).select('providerUserId').lean().catch(() => null);
    if (!service?.providerUserId) return none;
    const services = await Service.find({ providerUserId: service.providerUserId }).select('_id').lean();
    const visits = await Appointment.find({ userId: customerId, serviceId: { $in: services.map(sv => sv._id) } })
        .sort({ createdAt: -1 }).limit(100).select('patientName cardNumber').lean();

    // Newest visit first, so the first card seen for a person is their latest
    let cardNumber: string | undefined;
    const patients = new Map<string, { name: string; cardNumber?: string }>();
    for (const v of visits) {
        const name = v.patientName?.trim();
        if (!name) {
            cardNumber ??= v.cardNumber || undefined;
            continue;
        }
        const key = name.toLowerCase();
        const known = patients.get(key);
        if (!known) patients.set(key, { name, cardNumber: v.cardNumber || undefined });
        else known.cardNumber ??= v.cardNumber || undefined;
    }
    return { cardNumber, patients: [...patients.values()].slice(0, 8) };
};

const applyProviderScopeToQuery = async (
    userId: string,
    query: any
): Promise<{ success: boolean; errorResponse?: { status: number; json: any } }> => {
    const scope = await loadProviderScope(userId);
    if (!scope) {
        return {
            success: false,
            errorResponse: { status: 403, json: { message: 'Provider assignment required' } },
        };
    }
    query.serviceId = { $in: scope.serviceIds };
    return { success: true };
};

const validateStaffAppointmentAccess = async (
    paramId: any,
    staffUserId: string,
    role?: string
): Promise<{ valid: boolean; appointmentId?: string; errorResponse?: { status: number; json: any } }> => {
    const idValidation = validateAppointmentId(paramId);
    if (!idValidation.valid) return idValidation;

    const appointmentId = idValidation.appointmentId!;
    const hasAccess = await queueService.validateStaffAccess(staffUserId, appointmentId, role);
    if (!hasAccess) {
        return {
            valid: false,
            errorResponse: { status: 403, json: { message: 'You do not have access to this appointment' } },
        };
    }
    return { valid: true, appointmentId };
};

const ETHIOPIAN_TZ = 'Africa/Addis_Ababa';

const ethiopianDateOf = (input: Date | string): string =>
    new Intl.DateTimeFormat('en-CA', { timeZone: ETHIOPIAN_TZ }).format(new Date(input));

// Day-level slot key in Ethiopian timezone — all bookings on the same calendar day share one counter.
const slotDayKey = (date: Date | string): string =>
    new Date(`${ethiopianDateOf(date)}T00:00:00.000+03:00`).toISOString();

// Staff may navigate the calendar to other dates (view-only), but actions that
// change queue state — serve/miss/release — must only run against today.
const assertAppointmentIsToday = (isoDate: string): { ok: true } | { ok: false; status: number; message: string } => {
    const apptDay = ethiopianDateOf(isoDate);
    const today = ethiopianDateOf(new Date());
    if (apptDay !== today) {
        return { ok: false, status: 400, message: `This action is only allowed for today's appointments (${today}), not ${apptDay}` };
    }
    return { ok: true };
};

const validateAndFetchAppointment = async (
    paramId: any
): Promise<{ valid: boolean; appointment?: any; errorResponse?: { status: number; json: any } }> => {
    const idValidation = validateAppointmentId(paramId);
    if (!idValidation.valid) return idValidation;

    const appointmentId = idValidation.appointmentId!;
    const appointment = await Appointment.findById(appointmentId);
    if (!appointment) {
        return {
            valid: false,
            errorResponse: { status: 404, json: { message: 'Appointment not found' } },
        };
    }
    return { valid: true, appointment };
};

/**
 * Direct booking — no customer payment. Tier limits apply to the business.
 */
export const createAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const { serviceId, slotInterval, estimatedTravelMinutes, idType, idNumber, idHolderName } = req.body;
        // Booking for someone else on this account (a parent, a child)
        const patientName = cleanText(req.body.patientName, 80);
        // Normalize to ISO string regardless of whether upstream passed a Date or a string,
        // so Mongoose's String schema never falls back to Date.prototype.toString().
        const rawDate = req.body.appointmentDate;
        const appointmentDate = rawDate instanceof Date
            ? rawDate.toISOString()
            : String(rawDate);

        const [service, existing, activeCount] = await Promise.all([
            Service.findById(serviceId).lean(),
            // One active booking per person per service: a family booking
            // for two of its members on one phone is two people
            Appointment.findOne({
                userId: req.user.id,
                serviceId,
                patientName: samePatient(patientName),
                status: { $in: UNCOMPLETED_STATUSES },
            }).lean(),
            Appointment.countDocuments({
                userId: req.user.id,
                status: { $in: UNCOMPLETED_STATUSES },
            }),
        ]);

        if (!service) return res.status(404).json({ message: 'Service not found' });
        if ((service as any).deletedAt) return res.status(400).json({ message: 'Service is no longer available', messageAm: 'ይህ አገልግሎት ከእንግዲህ አይገኝም።' });
        if ((service as any).status !== 'ACTIVE') return res.status(400).json({ message: 'Service is not active', messageAm: 'ይህ አገልግሎት አሁን ገቢር አይደለም።' });
        // A clinic's doctor, lab or pharmacy is reached through the card room,
        // not booked directly: staff send the patient on, keeping their number
        if ((service as any).onlineBookingEnabled === false) {
            return res.status(403).json({
                error: 'ONLINE_BOOKING_DISABLED',
                message: 'This service is not booked online. Book the reception / card room, and staff will send you on.',
                messageAm: 'ይህ አገልግሎት በኦንላይን አይያዝም። የካርድ ክፍል ወይም መቀበያ ቀጠሮ ይያዙ፤ ሰራተኞች ያስተላልፉዎታል።',
            });
        }

        const providerSub = await getActiveSubscription(String((service as any).providerUserId));
        if (!isSubscriptionActive(providerSub)) {
            return res.status(400).json({ message: 'This service is currently unavailable for booking.', messageAm: 'ይህ አገልግሎት አሁን ለቀጠሮ አይገኝም።' });
        }
        if (existing) {
            return res.status(400).json({
                message: patientName
                    ? `${patientName} already has an active appointment for this service.`
                    : 'You already have an active appointment for this service. Please wait for it to complete or cancel it before booking again.',
            });
        }

        if (activeCount >= GLOBAL_ACTIVE_BOOKING_LIMIT) {
            return res.status(429).json({
                error: 'BOOKING_LIMIT_REACHED',
                message: `You already have ${activeCount} active appointments. Complete or cancel one before booking another.`,
                limit: GLOBAL_ACTIVE_BOOKING_LIMIT,
            });
        }

        const svc = service as any;
        let normalizedIdType: 'FAYDA' | 'KEBELE' | 'PASSPORT' | 'DRIVER_LICENSE' | undefined;
        let normalizedIdNumber: string | undefined;
        let normalizedIdHolderName: string | undefined;

        if (svc.requireIdVerification) {
            const accepted: string[] = Array.isArray(svc.acceptedIdTypes) && svc.acceptedIdTypes.length > 0
                ? svc.acceptedIdTypes
                : ['FAYDA', 'KEBELE', 'PASSPORT', 'DRIVER_LICENSE'];
            if (!idType || !accepted.includes(String(idType))) {
                return res.status(400).json({
                    error: 'ID_REQUIRED',
                    message: `This service requires an ID. Accepted: ${accepted.join(', ')}.`,
                    acceptedIdTypes: accepted,
                });
            }
            const cleanNumber = normalizeIdNumber(idNumber);
            const idFormatError = validateIdFormat(String(idType), cleanNumber);
            if (idFormatError) {
                return res.status(400).json({ error: 'ID_INVALID', message: idFormatError });
            }
            const holder = typeof idHolderName === 'string' ? idHolderName.trim() : '';
            if (holder.length < 2) {
                return res.status(400).json({ error: 'ID_HOLDER_REQUIRED', message: 'Name on the ID is required.' });
            }
            normalizedIdType = idType;
            normalizedIdNumber = cleanNumber;
            normalizedIdHolderName = holder;
        }

        const providerUserId = svc.providerUserId;
        if (providerUserId) {
            const blocked = await isCustomerBlockedForProvider(String(providerUserId), req.user.id);
            if (blocked) {
                return res.status(403).json({
                    error: 'CUSTOMER_BLOCKED',
                    message: 'You are temporarily blocked from booking with this business due to no-shows. Please contact the business to resolve.',
                });
            }

            const tierCheck = await canCreateAppointment(String(providerUserId));
            if (!tierCheck.allowed) {
                return res.status(403).json({
                    error: 'TIER_LIMIT_REACHED',
                    message: 'This business has reached its monthly appointment limit. Please try again next month.',
                    current: tierCheck.current,
                    limit: tierCheck.limit,
                });
            }
        }

        const datePart = String(appointmentDate).split('T')[0];
        const dayStart = new Date(`${datePart}T00:00:00.000+03:00`).toISOString();
        const dayEnd = new Date(`${datePart}T23:59:59.999+03:00`).toISOString();
        const capacity = (service as any).deskCount || 1;
        const requestedSlotInterval = slotInterval || (service as any).slotInterval || 30;
        const startTime = (service as any).startTime || '08:00';
        const endTime = (service as any).endTime || '17:00';
        const startMinutes = parseInt(startTime.split(':')[0]) * 60 + parseInt(startTime.split(':')[1]);
        const endMinutes = parseInt(endTime.split(':')[0]) * 60 + parseInt(endTime.split(':')[1]);
        const totalPossibleSlots = Math.floor((endMinutes - startMinutes) / requestedSlotInterval) + 1;
        const maxDayCapacity = totalPossibleSlots * capacity;

        const existingBookings = await Appointment.countDocuments({
            serviceId,
            appointmentDate: { $gte: dayStart, $lt: dayEnd },
            status: { $in: UNCOMPLETED_STATUSES },
        });
        if (existingBookings >= maxDayCapacity) {
            return res.status(400).json({ message: 'This day is fully booked. Please select another date.', messageAm: 'ይህ ቀን ተሞልቷል። ሌላ ቀን ይምረጡ።' });
        }

        // A clinic keeps part of the day for people who walk in: past this many
        // online bookings, the rest are given out at the desk
        const onlineCap = Number(svc.maxOnlinePerDay) || 0;
        if (onlineCap > 0) {
            const onlineToday = await Appointment.countDocuments({
                serviceId,
                appointmentDate: { $gte: dayStart, $lt: dayEnd },
                assistedByStaff: { $exists: false },
                status: { $ne: 'CANCELLED' },
            });
            if (onlineToday >= onlineCap) {
                return res.status(400).json({
                    error: 'ONLINE_CAP_REACHED',
                    message: 'Online booking for this day is full. Please choose another day, or come in and get a number at the desk.',
                    messageAm: 'የዚህ ቀን የኦንላይን ቀጠሮ ተሞልቷል። ሌላ ቀን ይምረጡ ወይም በአካል መጥተው ተራ ይያዙ።',
                });
            }
        }

        const daySlotKey = slotDayKey(appointmentDate);
        const slot = await AppointmentSlot.findOneAndUpdate(
            { serviceId, appointmentDate: daySlotKey },
            {
                $inc: { bookedCount: 1 },
                $set: { capacity: maxDayCapacity },
                $setOnInsert: { createdAt: new Date() },
            },
            { upsert: true, returnDocument: 'after' }
        );

        if (slot.bookedCount > maxDayCapacity) {
            const actualBooked = await Appointment.countDocuments({
                serviceId,
                appointmentDate: { $gte: dayStart, $lt: dayEnd },
                status: { $in: UNCOMPLETED_STATUSES },
            });
            if (actualBooked >= maxDayCapacity) {
                await AppointmentSlot.findOneAndUpdate(
                    { serviceId, appointmentDate: daySlotKey },
                    { $inc: { bookedCount: -1 } }
                );
                return res.status(400).json({ message: 'This day is fully booked. Please select another date.', messageAm: 'ይህ ቀን ተሞልቷል። ሌላ ቀን ይምረጡ።' });
            }
        }

        // One daily counter per business, shared by its services (1, 2, 3, ...)
        const [queueNumber, cardNumber] = await Promise.all([
            nextTicketNumber((service as any).providerUserId, ethiopianDateOf(appointmentDate)),
            previousCardNumber(req.user.id, providerUserId, patientName),
        ]);

        const appointment = await Appointment.create({
            userId: req.user.id,
            patientName,
            cardNumber,
            serviceId,
            appointmentDate,
            queueNumber,
            // Location always comes from the service: the subcity the customer
            // filtered by is not necessarily where the service actually is.
            providerName: svc.providerName,
            subCity: svc.subCity,
            woreda: svc.woreda,
            slotInterval: requestedSlotInterval,
            estimatedTravelMinutes: estimatedTravelMinutes ?? 15,
            status: ethiopianDateOf(appointmentDate) === ethiopianDateOf(new Date()) ? 'WAITING' : 'SCHEDULED',
            idType: normalizedIdType,
            idNumber: normalizedIdNumber,
            idHolderName: normalizedIdHolderName,
        });

        await Promise.all([
            cacheService.resetCapacity(serviceId, datePart),
            cacheService.invalidateAvailability(serviceId, datePart),
        ]);

        sendQueueUpdate(String(serviceId));
        sendToUser(String(req.user.id), 'appointment-created', {
            appointmentId: appointment._id,
            queueNumber,
        });
        if (providerUserId) {
            sendToUser(String(providerUserId), 'provider-appointment-created', {
                appointmentId: appointment._id,
                serviceId: String(serviceId),
                queueNumber,
            });
        }
        sendToRole('STAFF', 'provider-appointment-created', {
            appointmentId: appointment._id,
            serviceId: String(serviceId),
            queueNumber,
        });

        void (async () => {
            try {
                if (providerUserId) await invalidateProviderCaches(String(providerUserId));
                const user = await User.findById(req.user.id).select('phone telegramChatId preferredLanguage firstName fatherName').lean() as any;
                if (user?.phone) {
                    const ethiopianDate = formatEthiopianDateForSMS(appointment.appointmentDate);
                    const lang: 'am' | 'en' = user.preferredLanguage || 'am';

                    const timeParts = new Intl.DateTimeFormat('en-CA', {
                        timeZone: 'Africa/Addis_Ababa',
                        hour: '2-digit', minute: '2-digit', hour12: false,
                    }).formatToParts(new Date(appointment.appointmentDate));
                    const hh = timeParts.find(p => p.type === 'hour')?.value ?? '00';
                    const mm = timeParts.find(p => p.type === 'minute')?.value ?? '00';
                    const ethiopianTime = formatEthiopianTimeForSMS(`${hh}:${mm}`, lang);

                    const woredaText = appointment.woreda || svc.woreda;
                    const locationParts = [
                        svc.area,
                        svc.landmark,
                        appointment.subCity || svc.subCity,
                        woredaText ? (lang === 'am' ? `ወረዳ ${woredaText}` : `Woreda ${woredaText}`) : null,
                    ].filter(Boolean);
                    const locationText = locationParts.join(' · ');
                    const address = svc.address ? `\n   <i>${svc.address}</i>` : '';
                    const mapLine = svc.mapUrl ? `\n🗺️ <a href="${svc.mapUrl}">${lang === 'am' ? 'ካርታ ይክፈቱ' : 'Open in Maps'}</a>` : '';

                    let notified = false;
                    if (user.telegramChatId) {
                        const header = lang === 'am' ? '✅ <b>ቀጠሮዎ ተረጋግጧል!</b>' : '✅ <b>Appointment Confirmed!</b>';
                        const queueLabel = lang === 'am' ? 'ተራ' : 'Queue';
                        const dateLabel = lang === 'am' ? 'ቀን' : 'Date';
                        const timeLabel = lang === 'am' ? 'ሰዓት' : 'Time';
                        const locLabel = lang === 'am' ? 'አካባቢ' : 'Location';
                        const lines = [
                            header,
                            '',
                            `📋 <b>${svc.name}</b>`,
                            svc.providerName ? `🏢 ${svc.providerName}` : '',
                            `🎫 ${queueLabel}: <b>${formatTicket(queueNumber)}</b>`,
                            `📅 ${dateLabel}: ${ethiopianDate}`,
                            `🕐 ${timeLabel}: ${ethiopianTime}`,
                            locationText ? `📍 ${locLabel}: ${locationText}${address}` : '',
                            mapLine ? mapLine.replace(/^\n/, '') : '',
                        ].filter(Boolean);
                        const msg = lines.join('\n');
                        const sent = await sendTelegramMessage(user.telegramChatId, msg, 'HTML');
                        if (sent) notified = true;
                    }
                    // Gated separately from the queue reminders: this is the
                    // customer's receipt and there is one per booking, so every
                    // paid tier carries it, while the higher-volume reminders
                    // stay on the upper tiers. Telegram is tried first either way.
                    if (!notified && (service as any).providerUserId) {
                        const smsAllowed = await canSendConfirmationSms(String((service as any).providerUserId));
                        if (smsAllowed) {
                            await sendBookingConfirmation(user.phone, (service as any).name, ethiopianDate, queueNumber, lang);
                        } else {
                            console.log(`[Booking] SMS confirmation skipped for ${appointment._id} — tier does not include it`);
                        }
                    }
                }
                await logAudit({
                    userId: req.user.id,
                    userRole: req.user.role,
                    action: 'APPOINTMENT_CREATE',
                    resource: 'Appointment',
                    resourceId: appointment._id,
                    details: { serviceId, appointmentDate, queueNumber },
                    status: 'SUCCESS',
                });
            } catch (err: any) {
                console.error('[createAppointment] post-create error:', err.message);
            }
        })();

        res.status(201).json({
            appointment,
            queueNumber,
            message: `Appointment confirmed. Queue number ${formatTicket(queueNumber)}.`,
        });
    } catch (err: any) {
        console.error('[createAppointment] error:', err);
        res.status(500).json({ message: err.message || 'Failed to create appointment' });
    }
};

/**
 * Where a customer stands in today's line, for their own active bookings:
 * how many are ahead of them and which numbers are being served now. Only
 * numbers, never other customers' details; the queue screen shows the same.
 * People who stepped away are out of the line, so not counted as ahead.
 */
// Line order: emergencies, then other priority patients, then everyone else,
// by number within each. Must match the staff queue's order on the frontend.
const priorityRank = (a: { priority?: string | null }) =>
    a.priority === 'EMERGENCY' ? 0 : a.priority ? 1 : 2;
const goesBefore = (x: { priority?: string | null; queueNumber: number }, y: { priority?: string | null; queueNumber: number }) =>
    priorityRank(x) - priorityRank(y) < 0 || (priorityRank(x) === priorityRank(y) && x.queueNumber < y.queueNumber);

const attachQueueInfo = async (items: any[]) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa' }).format(new Date());
    const dayStart = new Date(`${today}T00:00:00.000+03:00`).toISOString();
    const dayEnd = new Date(`${today}T23:59:59.999+03:00`).toISOString();
    const isToday = (d: string) => d >= dayStart && d <= dayEnd;
    const active = items.filter(a => ['SCHEDULED', 'WAITING', 'SERVING'].includes(a.status) && a.serviceId?._id && isToday(a.appointmentDate));
    const serviceIds = [...new Set(active.map(a => String(a.serviceId._id)))];
    await Promise.all(serviceIds.map(async id => {
        const [line, serving] = await Promise.all([
            Appointment.find({
                serviceId: id,
                status: { $in: ['SCHEDULED', 'WAITING'] },
                appointmentDate: { $gte: dayStart, $lte: dayEnd },
                onHoldSince: { $exists: false },
            }).select('queueNumber priority').lean(),
            Appointment.find({ serviceId: id, status: 'SERVING', appointmentDate: { $gte: dayStart, $lte: dayEnd } })
                .select('queueNumber').sort({ calledAt: -1 }).limit(3).lean(),
        ]);
        for (const a of active.filter(x => String(x.serviceId._id) === id)) {
            a.queueInfo = {
                ahead: a.status === 'SERVING' || a.onHoldSince ? 0 : line.filter(l => goesBefore(l, a)).length,
                nowServing: serving.map(sv => sv.queueNumber),
            };
        }
    }));
    return items;
};

export const getAllAppointments = async (req: AuthRequest, res: Response) => {
    try {
        const { serviceId, date, activeOnly, page, limit, status, startDate, endDate, q } = req.query;
        const query: any = {};
        const normalizedLimit = Math.min(100, Math.max(1, Number(limit) || DEFAULT_PAGE_LIMIT));

        if (serviceId) query.serviceId = serviceId;
        if (date) {
            const dateStr = String(date);
            const dayStart = new Date(`${dateStr}T00:00:00.000+03:00`).toISOString();
            const dayEnd = new Date(`${dateStr}T23:59:59.999+03:00`).toISOString();
            query.appointmentDate = { $gte: dayStart, $lte: dayEnd };
        }
        if (startDate || endDate) {
            const start = startDate ? new Date(`${startDate}T00:00:00.000+03:00`).toISOString() : undefined;
            const end = endDate ? new Date(`${endDate}T23:59:59.999+03:00`).toISOString() : undefined;
            query.appointmentDate = { ...(start ? { $gte: start } : {}), ...(end ? { $lte: end } : {}) };
        }
        if (req.user.role === 'CUSTOMER') {
            query.userId = req.user.id;
        } else if (req.user.role === 'PROVIDER') {
            const services = await Service.find({ providerUserId: req.user.id, deletedAt: null }).select('_id').lean();
            const serviceIds = services.map(s => s._id);
            if (serviceIds.length === 0) return res.json({ items: [], total: 0, page: 1, limit: normalizedLimit });
            query.serviceId = { $in: serviceIds };
        } else {
            const scopeResult = await applyProviderScopeToQuery(req.user.id, query);
            if (!scopeResult.success) {
                return res.status(scopeResult.errorResponse!.status).json(scopeResult.errorResponse!.json);
            }
        }
        if (activeOnly === '1' || activeOnly === 'true') query.status = { $in: UNCOMPLETED_STATUSES };
        if (status) {
            const normalized = String(status).split(',').map(s => s.trim()).filter(Boolean);
            if (normalized.length > 0) query.status = { $in: normalized };
        }

        // Search (business side only): customer name words, phone digits, or a
        // queue number. Resolved to user ids first so the count and the page
        // both use the same filter.
        const search = typeof q === 'string' ? q.trim().slice(0, 60) : '';
        if (search && req.user.role !== 'CUSTOMER') {
            const escape = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const queueMatch = search.match(/^#?(\d{1,5})$/);
            const digits = search.replace(/\D/g, '');
            const words = search.split(/\s+/).filter(Boolean).filter(w => !/^#?\d+$/.test(w));
            const userConditions: any[] = [];
            if (words.length > 0) {
                userConditions.push({
                    $and: words.map(w => {
                        const rx = new RegExp(escape(w), 'i');
                        return { $or: [{ firstName: rx }, { fatherName: rx }, { grandfatherName: rx }] };
                    }),
                });
            }
            if (digits.length >= 3 && words.length === 0) userConditions.push({ phone: new RegExp(escape(digits)) });
            const users = userConditions.length > 0
                ? await User.find({ $or: userConditions }).select('_id').limit(500).lean()
                : [];
            const orConditions: any[] = [];
            if (users.length > 0) orConditions.push({ userId: { $in: users.map(u => u._id) } });
            if (queueMatch) orConditions.push({ queueNumber: Number(queueMatch[1]) });
            if (orConditions.length === 0) return res.json({ items: [], total: 0, page: 1, limit: normalizedLimit });
            query.$or = orConditions;
        }

        const normalizedPage = Math.max(1, Number(page) || 1);

        const aggregationQuery: any = { ...query };
        if (aggregationQuery.serviceId && typeof aggregationQuery.serviceId === 'string') {
            aggregationQuery.serviceId = new mongoose.Types.ObjectId(aggregationQuery.serviceId);
        }
        if (aggregationQuery.serviceId?.$in) {
            aggregationQuery.serviceId.$in = aggregationQuery.serviceId.$in.map((id: any) =>
                typeof id === 'string' ? new mongoose.Types.ObjectId(id) : id
            );
        }
        if (aggregationQuery.userId && typeof aggregationQuery.userId === 'string') {
            aggregationQuery.userId = new mongoose.Types.ObjectId(aggregationQuery.userId);
        }

        const baseAggregation = [
            {
                $lookup: { from: 'services', localField: 'serviceId', foreignField: '_id', as: 'serviceData' },
            },
            { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'userData' } },
            {
                $addFields: {
                    serviceId: {
                        $cond: {
                            if: { $gt: [{ $size: '$serviceData' }, 0] },
                            then: {
                                _id: { $arrayElemAt: ['$serviceData._id', 0] },
                                name: { $arrayElemAt: ['$serviceData.name', 0] },
                                providerName: { $arrayElemAt: ['$serviceData.providerName', 0] },
                                subCity: { $arrayElemAt: ['$serviceData.subCity', 0] },
                                woreda: { $arrayElemAt: ['$serviceData.woreda', 0] },
                                area: { $arrayElemAt: ['$serviceData.area', 0] },
                                landmark: { $arrayElemAt: ['$serviceData.landmark', 0] },
                                address: { $arrayElemAt: ['$serviceData.address', 0] },
                                buildingName: { $arrayElemAt: ['$serviceData.buildingName', 0] },
                                mapUrl: { $arrayElemAt: ['$serviceData.mapUrl', 0] },
                                slotInterval: { $arrayElemAt: ['$serviceData.slotInterval', 0] },
                                category: { $arrayElemAt: ['$serviceData.category', 0] },
                                deskLabels: { $arrayElemAt: ['$serviceData.deskLabels', 0] },
                            },
                            else: null,
                        },
                    },
                    userId: {
                        $cond: {
                            if: { $gt: [{ $size: '$userData' }, 0] },
                            then: {
                                _id: { $arrayElemAt: ['$userData._id', 0] },
                                firstName: { $arrayElemAt: ['$userData.firstName', 0] },
                                fatherName: { $arrayElemAt: ['$userData.fatherName', 0] },
                                grandfatherName: { $arrayElemAt: ['$userData.grandfatherName', 0] },
                                phone: { $arrayElemAt: ['$userData.phone', 0] },
                                profilePicture: { $arrayElemAt: ['$userData.profilePicture', 0] },
                            },
                            else: null,
                        },
                    },
                },
            },
            { $project: { serviceData: 0, userData: 0 } },
        ];

        if (page || limit) {
            const [items, total] = await Promise.all([
                Appointment.aggregate([
                    { $match: aggregationQuery },
                    { $sort: { appointmentDate: -1 } },
                    { $skip: (normalizedPage - 1) * normalizedLimit },
                    { $limit: normalizedLimit },
                    ...baseAggregation,
                ]),
                Appointment.countDocuments(query),
            ]);
            if (req.user.role === 'CUSTOMER') await attachQueueInfo(items);
            return res.json({ items, total, page: normalizedPage, limit: normalizedLimit });
        }

        const list = await Appointment.aggregate([
            { $match: aggregationQuery },
            { $sort: { appointmentDate: -1 } },
            ...baseAggregation,
        ]);
        if (req.user.role === 'CUSTOMER') await attachQueueInfo(list);
        res.json(list);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const todayAppointments = async (req: AuthRequest, res: Response) => {
    try {
        const { date } = req.query;
        const matchStage: any = {};
        if (date) {
            const dateStr = String(date);
            // Ethiopia is UTC+3. Day boundaries in UTC: [dateStr 00:00+03:00, dateStr+1 00:00+03:00)
            const dayStart = new Date(`${dateStr}T00:00:00.000+03:00`).toISOString();
            const dayEnd = new Date(`${dateStr}T23:59:59.999+03:00`).toISOString();
            matchStage.appointmentDate = { $gte: dayStart, $lte: dayEnd };
        }

        if (req.user.role === 'CUSTOMER') {
            matchStage.userId = req.user.id;
        } else if (req.user.role === 'PROVIDER') {
            const cacheKey = `provider:services:${req.user.id}`;
            let serviceIds = await cacheService.get(cacheKey);
            if (!serviceIds) {
                const services = await Service.find({ providerUserId: req.user.id, deletedAt: null }).select('_id').lean();
                serviceIds = services.map(s => s._id);
                await cacheService.set(cacheKey, serviceIds, 300);
            }
            if (serviceIds.length === 0) return res.json([]);
            matchStage.serviceId = { $in: serviceIds };
        } else {
            const cacheKey = `staff:services:${req.user.id}`;
            let serviceIds = await cacheService.get(cacheKey);
            if (!serviceIds) {
                const scopeResult = await applyProviderScopeToQuery(req.user.id, matchStage);
                if (!scopeResult.success) {
                    return res.status(scopeResult.errorResponse!.status).json(scopeResult.errorResponse!.json);
                }
                serviceIds = matchStage.serviceId?.$in || [];
                if (serviceIds.length > 0) await cacheService.set(cacheKey, serviceIds, 300);
            } else {
                matchStage.serviceId = { $in: serviceIds };
            }
        }

        if (matchStage.serviceId?.$in) {
            matchStage.serviceId.$in = matchStage.serviceId.$in.map((id: any) =>
                typeof id === 'string' ? new mongoose.Types.ObjectId(id) : id
            );
        }

        const list = await Appointment.aggregate([
            { $match: matchStage },
            { $lookup: { from: 'services', localField: 'serviceId', foreignField: '_id', as: 'serviceData' } },
            { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'userData' } },
            {
                $addFields: {
                    serviceId: {
                        _id: { $arrayElemAt: ['$serviceData._id', 0] },
                        name: { $arrayElemAt: ['$serviceData.name', 0] },
                        providerName: { $arrayElemAt: ['$serviceData.providerName', 0] },
                        subCity: { $arrayElemAt: ['$serviceData.subCity', 0] },
                        woreda: { $arrayElemAt: ['$serviceData.woreda', 0] },
                        slotInterval: { $arrayElemAt: ['$serviceData.slotInterval', 0] },
                        category: { $arrayElemAt: ['$serviceData.category', 0] },
                        deskCount: { $arrayElemAt: ['$serviceData.deskCount', 0] },
                        deskLabels: { $arrayElemAt: ['$serviceData.deskLabels', 0] },
                    },
                    userId: {
                        _id: { $arrayElemAt: ['$userData._id', 0] },
                        firstName: { $arrayElemAt: ['$userData.firstName', 0] },
                        fatherName: { $arrayElemAt: ['$userData.fatherName', 0] },
                        grandfatherName: { $arrayElemAt: ['$userData.grandfatherName', 0] },
                        phone: { $arrayElemAt: ['$userData.phone', 0] },
                        profilePicture: { $arrayElemAt: ['$userData.profilePicture', 0] },
                    },
                },
            },
            { $project: { serviceData: 0, userData: 0 } },
        ]);

        res.json(list);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const getAvailability = async (req: AuthRequest, res: Response) => {
    try {
        const { serviceId } = req.query;
        if (!serviceId) return res.status(400).json({ message: 'serviceId is required' });

        if (req.user.role !== 'CUSTOMER') {
            const scope = await loadProviderScope(req.user.id, req.user.role);
            if (!scope) return res.status(403).json({ message: 'Provider assignment required' });
            const allowed = scope.serviceIds.some(id => String(id) == String(serviceId));
            if (!allowed) return res.status(403).json({ message: 'Forbidden' });
        }

        const appointments = await Appointment.find({
            serviceId: String(serviceId),
            status: { $in: UNCOMPLETED_STATUSES },
        }).select('appointmentDate').lean();

        res.json(appointments);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const serveAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id, req.user.role);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status).json(validation.errorResponse!.json);
        }
        const appointmentId = validation.appointmentId!;
        const appt = await Appointment.findById(appointmentId).select('appointmentDate serviceId').lean();
        if (!appt) return res.status(404).json({ message: 'Appointment not found' });
        const dayCheck = assertAppointmentIsToday(appt.appointmentDate);
        if (!dayCheck.ok) return res.status(dayCheck.status).json({ message: dayCheck.message });

        // Called at the booked time or later, never before: someone booked for
        // 11:00 may not be here yet. A queue running late is fine.
        const dueAt = new Date(appt.appointmentDate);
        if (dueAt.getTime() > Date.now()) {
            const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Addis_Ababa', hour: '2-digit', minute: '2-digit' }).format(dueAt);
            return res.status(409).json({ message: `Booked for ${time}. They can be called from then.`, code: 'NOT_YET_DUE' });
        }

        // Every call names a place, so the TV can say which room or window:
        // a one-desk service calls to desk 1. Two ways of working share this:
        // at a bank each window's own staff member calls to their window,
        // while at a clinic or salon a receptionist (staff with no window,
        // or the provider) sends each person to a room or chair they pick.
        // A provider who picks none is working alone, at desk 1.
        const svc = await Service.findById(appt.serviceId).select('deskCount deskLabels category').lean();
        const desks = (svc as any)?.deskCount || 1;
        const requested = Number(req.body?.deskNumber);
        const picked = Number.isInteger(requested) && requested >= 1 && requested <= desks ? requested : undefined;
        let deskNumber: number | undefined;
        if (desks === 1) {
            deskNumber = 1;
        } else if (req.user.role === 'PROVIDER') {
            deskNumber = picked ?? 1;
        } else {
            const staff = await User.findById(req.user.id).select('assignedDeskNumber').lean();
            deskNumber = staff?.assignedDeskNumber ?? picked;
        }
        // One number at a window at a time. A second call would leave the first
        // on the TV with nobody to finish it, so staff finish (or send back)
        // the current one first; Complete with auto-next does that in one tap.
        // A multi-desk service served without a window named is left alone.
        if (deskNumber || desks === 1) {
            const current = await Appointment.findOne({
                serviceId: appt.serviceId,
                status: 'SERVING',
                _id: { $ne: appointmentId },
                // One desk: anyone serving is at it, including calls made
                // before numbers were given to one-desk services
                ...(deskNumber && desks > 1 ? { assignedDeskNumber: deskNumber } : {}),
            }).select('queueNumber').lean();
            if (current) {
                return res.status(409).json({
                    message: `Number ${formatTicket(current.queueNumber)} is still being served${deskNumber ? ` at ${callPoint((svc as any)?.category).en} ${deskName((svc as any)?.deskLabels, deskNumber)}` : ''}. Complete it first.`,
                    code: 'WINDOW_BUSY',
                });
            }
        }
        const updated = await queueService.serveAppointment(appointmentId, req.user.id, deskNumber);

        const [service] = await Promise.all([
            Service.findById(updated.serviceId).select('providerUserId').lean(),
            logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_SERVE', 'Appointment', updated._id, { deskNumber }),
        ]);
        if (service) invalidateProviderCaches(String(service.providerUserId));

        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const markArrived = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id, req.user.role);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status).json(validation.errorResponse!.json);
        }
        const updated = await queueService.markArrived(validation.appointmentId!);
        await logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_ARRIVED', 'Appointment', updated._id);
        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const holdAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id, req.user.role);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status).json(validation.errorResponse!.json);
        }
        const updated = await queueService.holdAppointment(validation.appointmentId!);
        await logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_HOLD', 'Appointment', updated._id);
        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const requeueAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id, req.user.role);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status).json(validation.errorResponse!.json);
        }
        const updated = await queueService.requeueAppointment(validation.appointmentId!);
        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const completeAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id, req.user.role);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status).json(validation.errorResponse!.json);
        }
        const updated = await queueService.completeAppointment(validation.appointmentId!);

        const [service] = await Promise.all([
            Service.findById(updated.serviceId).select('providerUserId').lean(),
            logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_COMPLETE', 'Appointment', updated._id),
        ]);
        if (service) invalidateProviderCaches(String(service.providerUserId));

        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const missAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id, req.user.role);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status).json(validation.errorResponse!.json);
        }
        const appt = await Appointment.findById(validation.appointmentId!).select('appointmentDate').lean();
        if (!appt) return res.status(404).json({ message: 'Appointment not found' });
        const dayCheck = assertAppointmentIsToday(appt.appointmentDate);
        if (!dayCheck.ok) return res.status(dayCheck.status).json({ message: dayCheck.message });
        const updated = await queueService.missAppointment(validation.appointmentId!);

        const [service] = await Promise.all([
            Service.findById(updated.serviceId).select('providerUserId').lean(),
            logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_MISS', 'Appointment', updated._id),
        ]);
        if (service) invalidateProviderCaches(String(service.providerUserId));

        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const reactivateAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id, req.user.role);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status).json(validation.errorResponse!.json);
        }
        const updated = await queueService.reactivateAppointment(
            validation.appointmentId!,
            req.user.id,
            req.body?.reason
        );

        const [service] = await Promise.all([
            Service.findById(updated.serviceId).select('providerUserId').lean(),
            logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_REACTIVATE', 'Appointment', updated._id, { reason: req.body?.reason }),
        ]);
        if (service) invalidateProviderCaches(String(service.providerUserId));

        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const releaseAppointment = async (req: AuthRequest, res: Response) => {
    const validation = await validateAndFetchAppointment(req.params.id);
    if (!validation.valid) {
        return res.status(validation.errorResponse!.status).json(validation.errorResponse!.json);
    }
    const appointment = validation.appointment!;

    if (req.user.role !== 'ADMIN') {
        const hasAccess = await queueService.validateStaffAccess(req.user.id, String(appointment._id), req.user.role);
        if (!hasAccess) return res.status(403).json({ message: 'You do not have access to this appointment' });
    }

    const dayCheck = assertAppointmentIsToday(appointment.appointmentDate);
    if (!dayCheck.ok) return res.status(dayCheck.status).json({ message: dayCheck.message });

    appointment.status = 'CANCELLED';
    appointment.cancelledByRole = req.user.role === 'PROVIDER' ? 'PROVIDER' : 'STAFF';
    appointment.cancelledAt = new Date();
    appointment.cancellationReason = (req.body && req.body.reason) || 'Released by staff';
    await appointment.save();

    await AppointmentSlot.findOneAndUpdate(
        { serviceId: appointment.serviceId, appointmentDate: slotDayKey(appointment.appointmentDate), bookedCount: { $gt: 0 } },
        { $inc: { bookedCount: -1 } }
    );

    const service = await Service.findById(appointment.serviceId).select('providerUserId').lean();
    if (service) await invalidateProviderCaches(String(service.providerUserId));

    sendQueueUpdate(String(appointment.serviceId));

    await logAudit({
        userId: req.user.id,
        userRole: req.user.role,
        action: 'APPOINTMENT_CANCEL',
        resource: 'Appointment',
        resourceId: appointment._id,
        details: { reason: appointment.cancellationReason, releasedByStaff: true },
        ip: getClientIp(req),
        userAgent: getUserAgent(req),
    });

    sendToUser(String(appointment.userId), 'appointment-released', {
        appointmentId: appointment._id,
        message: 'Your appointment was released',
    });

    res.json({ ...appointment.toObject(), message: 'Appointment released' });
};

export const cancelAppointment = async (req: AuthRequest, res: Response) => {
    const validation = await validateAndFetchAppointment(req.params.id);
    if (!validation.valid) {
        return res.status(validation.errorResponse!.status).json(validation.errorResponse!.json);
    }
    const appointment = validation.appointment!;

    if (appointment.userId.toString() !== req.user.id) {
        return res.status(403).json({ message: 'Forbidden' });
    }
    if (!UNCOMPLETED_STATUSES.includes(appointment.status)) {
        return res.status(400).json({ message: 'Appointment cannot be cancelled', messageAm: 'ቀጠሮው ሊሰረዝ አይችልም።' });
    }

    appointment.status = 'CANCELLED';
    appointment.cancelledByRole = 'CUSTOMER';
    appointment.cancelledAt = new Date();
    await appointment.save();

    res.json({
        appointment,
        message: 'Appointment cancelled',
    });

    void (async () => {
        try {
            const dateString = typeof appointment.appointmentDate === 'string'
                ? appointment.appointmentDate.split('T')[0]
                : (appointment.appointmentDate as Date).toISOString().split('T')[0];

            const [service] = await Promise.all([
                Service.findById(appointment.serviceId).select('providerUserId name').lean(),
                AppointmentSlot.findOneAndUpdate(
                    { serviceId: appointment.serviceId, appointmentDate: slotDayKey(appointment.appointmentDate), bookedCount: { $gt: 0 } },
                    { $inc: { bookedCount: -1 } }
                ),
                cacheService.resetCapacity(appointment.serviceId.toString(), dateString),
                cacheService.invalidateAvailability(appointment.serviceId.toString(), dateString),
            ]);

            if (service) await invalidateProviderCaches(String(service.providerUserId));
            sendQueueUpdate(String(appointment.serviceId));
            if (service?.providerUserId) {
                sendToUser(String(service.providerUserId), 'provider-appointment-updated', {
                    appointmentId: appointment._id,
                    status: 'CANCELLED',
                });
            }

            await logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_CANCEL', 'Appointment', appointment._id);

            const tgUser = await User.findById(req.user.id).select('telegramChatId preferredLanguage').lean() as any;
            if (tgUser?.telegramChatId) {
                const lang: 'am' | 'en' = tgUser.preferredLanguage || 'am';
                const svcName = (service as any)?.name || '';
                const msg = lang === 'am'
                    ? `❌ <b>ቀጠሮ ተሰርዟል</b>\n\n📋 ${svcName}`
                    : `❌ <b>Booking Cancelled</b>\n\n📋 ${svcName}`;
                await sendTelegramMessage(tgUser.telegramChatId, msg, 'HTML');
            }
        } catch (err: any) {
            console.error('[cancelAppointment] post-cancel error:', err.message);
        }
    })();
};

/**
 * Staff-assisted booking: STAFF/PROVIDER books on behalf of a walk-in citizen.
 */
export const staffAssistedBooking = async (req: AuthRequest, res: Response) => {
    try {
        const {
            citizenPhone,
            citizenFirstName,
            citizenFatherName,
            serviceId,
            appointmentDate: rawAppointmentDate,
            appointmentTime,
            notes,
            forceBook,
            idType,
            idNumber,
            idHolderName,
            needsAssistance,
        } = req.body;
        const patientName = cleanText(req.body.patientName, 80);
        // Elderly or rural patients often have no phone: they are booked by
        // name alone and keep the paper ticket
        const noPhone = req.body.noPhone === true;
        const staffCardNumber = cleanText(req.body.cardNumber, 40);
        const priority: Priority | undefined = PRIORITIES.includes(req.body.priority) ? req.body.priority : undefined;

        const appointmentDate = String(rawAppointmentDate || '');
        if (noPhone && !patientName) {
            return res.status(400).json({ error: 'PATIENT_NAME_REQUIRED', message: "Patient's name is required when there is no phone." });
        }
        if ((!noPhone && !citizenPhone) || !serviceId || !appointmentDate || !appointmentTime) {
            return res.status(400).json({
                error: 'Missing required fields: citizenPhone, serviceId, appointmentDate, appointmentTime',
            });
        }

        const normalizedPhone = noPhone ? '' : normalizeEthiopianPhone(citizenPhone);
        if (!noPhone && !/^0[97]\d{8}$/.test(normalizedPhone)) {
            return res.status(400).json({
                error: 'Invalid phone number',
                message: 'Phone number must be 10 digits starting with 09 or 07',
            });
        }

        if (!req.user || !['STAFF', 'ADMIN', 'PROVIDER'].includes(req.user.role)) {
            return res.status(403).json({ error: 'Only staff can use this endpoint' });
        }

        const service = await Service.findById(serviceId).lean();
        const serviceValidation = validateServiceAvailability(service, 'error');
        if (!serviceValidation.valid) {
            return res.status(serviceValidation.errorResponse!.status).json(serviceValidation.errorResponse!.json);
        }
        const validService = service!;

        // Provider-level walk-in controls. Admins bypass; providers/staff are gated.
        if (req.user.role === 'STAFF' || req.user.role === 'PROVIDER') {
            const scope = await loadProviderScope(req.user.id, req.user.role);
            if (!scope || !scope.serviceIds.some(id => String(id) === String(validService._id))) {
                return res.status(403).json({ error: 'FORBIDDEN', message: 'You can only book walk-ins for your own services' });
            }

            if ((validService as any).walkInBookingEnabled === false) {
                return res.status(403).json({
                    error: 'WALK_IN_DISABLED',
                    message: 'Walk-in booking is disabled for this service. Ask the citizen to book online.',
                });
            }

            const configuredCap = (validService as any).maxWalkInsPerDay;
            const cap = typeof configuredCap === 'number' && Number.isFinite(configuredCap)
                ? configuredCap
                : WALK_IN_DAILY_CAP_PER_STAFF;

            if (cap > 0) {
                const todayDay = ethiopianDateOf(new Date());
                const todayStart = new Date(`${todayDay}T00:00:00.000+03:00`).toISOString();
                const todayEnd = new Date(`${todayDay}T23:59:59.999+03:00`).toISOString();
                const walkInsToday = await Appointment.countDocuments({
                    assistedByStaff: req.user.id,
                    serviceId: validService._id,
                    createdAt: { $gte: new Date(todayStart), $lte: new Date(todayEnd) },
                    // A follow-up the doctor booked is not a walk-in
                    followUpOf: { $exists: false },
                });
                if (walkInsToday >= cap) {
                    return res.status(429).json({
                        error: 'WALK_IN_CAP_REACHED',
                        message: `Daily walk-in limit reached (${cap}). Ask the citizen to book online.`,
                        limit: cap,
                        current: walkInsToday,
                    });
                }
            }
        }

        let parsedDate: Date;
        try {
            parsedDate = new Date(appointmentDate);
            if (isNaN(parsedDate.getTime())) throw new Error('Invalid date');
        } catch {
            return res.status(400).json({ error: 'Invalid date format', received: appointmentDate });
        }
        const year = parsedDate.getFullYear();
        const month = String(parsedDate.getMonth() + 1).padStart(2, '0');
        const day = String(parsedDate.getDate()).padStart(2, '0');
        const dateOnly = `${year}-${month}-${day}`;
        const ethiopianDateTimeString = `${dateOnly}T${appointmentTime}:00.000+03:00`;
        const appointmentDateTime = new Date(ethiopianDateTimeString);
        if (isNaN(appointmentDateTime.getTime())) {
            return res.status(400).json({ error: 'Invalid time format', received: { appointmentDate, appointmentTime } });
        }
        if (appointmentDateTime < new Date()) {
            return res.status(400).json({ error: 'Cannot book appointments in the past' });
        }

        if (validService.providerUserId) {
            const tierCheck = await canCreateAppointment(String(validService.providerUserId));
            if (!tierCheck.allowed) {
                return res.status(403).json({
                    error: 'TIER_LIMIT_REACHED',
                    message: 'This business has reached its monthly appointment limit.',
                    current: tierCheck.current,
                    limit: tierCheck.limit,
                });
            }
        }

        let assistedIdType: 'FAYDA' | 'KEBELE' | 'PASSPORT' | 'DRIVER_LICENSE' | undefined;
        let assistedIdNumber: string | undefined;
        let assistedIdHolderName: string | undefined;
        if ((validService as any).requireIdVerification) {
            const accepted: string[] = Array.isArray((validService as any).acceptedIdTypes) && (validService as any).acceptedIdTypes.length > 0
                ? (validService as any).acceptedIdTypes
                : ['FAYDA', 'KEBELE', 'PASSPORT', 'DRIVER_LICENSE'];
            if (!idType || !accepted.includes(String(idType))) {
                return res.status(400).json({
                    error: 'ID_REQUIRED',
                    message: `This service requires an ID. Accepted: ${accepted.join(', ')}.`,
                    acceptedIdTypes: accepted,
                });
            }
            const cleanNumber = normalizeIdNumber(idNumber);
            const idFormatError = validateIdFormat(String(idType), cleanNumber);
            if (idFormatError) {
                return res.status(400).json({ error: 'ID_INVALID', message: idFormatError });
            }
            const holder = typeof idHolderName === 'string' ? idHolderName.trim() : `${citizenFirstName || ''} ${citizenFatherName || ''}`.trim();
            if (holder.length < 2) {
                return res.status(400).json({ error: 'ID_HOLDER_REQUIRED', message: 'Name on the ID is required.' });
            }
            assistedIdType = idType;
            assistedIdNumber = cleanNumber;
            assistedIdHolderName = holder;
        }

        let citizen = noPhone
            ? await walkInPlaceholder(validService.providerUserId)
            : await User.findOne({ phone: normalizedPhone });
        if (!citizen) {
            // A new customer's account needs their name; an existing one is
            // found by phone and keeps the name it has
            const firstName = typeof citizenFirstName === 'string' ? citizenFirstName.trim() : '';
            const fatherName = typeof citizenFatherName === 'string' ? citizenFatherName.trim() : '';
            if (!firstName || !fatherName) {
                return res.status(400).json({
                    error: 'NAME_REQUIRED',
                    message: 'First name and father name are required for a new customer.',
                });
            }
            try {
                citizen = await User.create({
                    firstName,
                    fatherName,
                    phone: normalizedPhone,
                    role: 'CUSTOMER',
                    phoneVerified: true,
                    isAssistedUser: true,
                });
            } catch (createError: any) {
                if (createError.code === 11000 || createError.message?.includes('duplicate key')) {
                    const existingUser = await User.findOne({ phone: normalizedPhone });
                    if (!existingUser) return res.status(500).json({ error: 'Failed to create or retrieve user' });
                    if (existingUser.role !== 'CUSTOMER') {
                        return res.status(400).json({
                            error: 'Phone number already registered',
                            message: `This phone number is already registered as ${existingUser.role}.`,
                            registeredRole: existingUser.role,
                        });
                    }
                    citizen = existingUser;
                } else {
                    throw createError;
                }
            }
        } else if (citizen.role !== 'CUSTOMER') {
            return res.status(400).json({
                error: 'Phone number already registered',
                message: `This phone number is already registered as ${citizen.role}.`,
                registeredRole: citizen.role,
            });
        }

        if (validService.providerUserId && !noPhone) {
            const blocked = await isCustomerBlockedForProvider(String(validService.providerUserId), citizen._id);
            if (blocked && !forceBook) {
                return res.status(403).json({
                    error: 'CUSTOMER_BLOCKED',
                    message: 'This customer is currently blocked by this business. Pass forceBook=true to override.',
                    canOverride: true,
                });
            }
        }

        const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
        const recentNoShows = await Appointment.countDocuments({
            userId: citizen._id,
            status: { $in: ['MISSED', 'MISSED_TIMEOUT', 'MISSED_EXPIRED'] },
            createdAt: { $gte: ninetyDaysAgo },
        });

        if (!noPhone && recentNoShows >= 3 && !forceBook) {
            return res.status(400).json({
                error: 'NO_SHOW_WARNING',
                message: `⚠️ This citizen has ${recentNoShows} no-shows in the past 3 months.`,
                noShowCount: recentNoShows,
                citizenName: `${citizen.firstName} ${citizen.fatherName}`,
                citizenPhone: citizen.phone,
                canOverride: true,
                hint: 'To proceed anyway, add "forceBook": true to your request',
            });
        }

        // Duplicates are per person: a mother booking herself and her child on
        // her phone is two patients, not a second booking
        const existingServiceAppointment = await Appointment.findOne({
            userId: citizen._id,
            serviceId: validService._id,
            patientName: samePatient(patientName),
            status: { $in: UNCOMPLETED_STATUSES },
        }).lean();

        if (existingServiceAppointment) {
            const ethiopianDate = formatEthiopianDateForSMS(existingServiceAppointment.appointmentDate);
            const ethiopianTime = existingServiceAppointment.appointmentTime
                ? formatEthiopianTimeForSMS(existingServiceAppointment.appointmentTime)
                : 'N/A';
            return res.status(400).json({
                error: 'DUPLICATE_BOOKING',
                message: `This citizen already has an active appointment for ${validService.name}`,
                existing: {
                    date: ethiopianDate,
                    time: ethiopianTime,
                    queueNumber: existingServiceAppointment.queueNumber || null,
                    status: existingServiceAppointment.status,
                },
            });
        }

        const startOfDay = new Date(`${dateOnly}T00:00:00.000+03:00`).toISOString();
        const endOfDay = new Date(`${dateOnly}T23:59:59.999+03:00`).toISOString();

        const existingAppointment = await Appointment.findOne({
            userId: citizen._id,
            patientName: samePatient(patientName),
            appointmentDate: { $gte: startOfDay, $lte: endOfDay },
            status: { $in: UNCOMPLETED_STATUSES },
        }).lean();

        if (existingAppointment) {
            return res.status(400).json({
                error: 'Citizen already has an appointment on this date',
                existing: {
                    date: existingAppointment.appointmentDate,
                    time: existingAppointment.appointmentTime,
                    service: existingAppointment.serviceId,
                },
            });
        }

        const [queueNumber, carriedCardNumber] = await Promise.all([
            nextTicketNumber((validService as any).providerUserId, ethiopianDateOf(appointmentDateTime)),
            staffCardNumber ? Promise.resolve(undefined) : previousCardNumber(citizen._id, validService.providerUserId, patientName),
        ]);
        // Booked today at the desk: the customer is here and has the number on
        // paper, so no "your turn is near" SMS or Telegram for them
        const walkInToday = ethiopianDateOf(appointmentDateTime) === ethiopianDateOf(new Date());

        const appointment = await Appointment.create({
            userId: citizen._id,
            serviceId: validService._id,
            appointmentDate: appointmentDateTime.toISOString(),
            appointmentTime,
            queueNumber,
            status: walkInToday ? 'WAITING' : 'SCHEDULED',
            bookingType: 'APPOINTMENT',
            assistedByStaff: req.user.id,
            smartSmsSent: walkInToday,
            needsAssistance: Boolean(needsAssistance),
            providerName: validService.providerName,
            subCity: validService.subCity,
            woreda: validService.woreda,
            slotInterval: validService.slotInterval || 30,
            estimatedTravelMinutes: 15,
            idType: assistedIdType,
            idNumber: assistedIdNumber,
            idHolderName: assistedIdHolderName,
            patientName,
            cardNumber: staffCardNumber ?? carriedCardNumber,
            priority,
        });

        await logAudit({
            userId: req.user.id,
            action: 'STAFF_ASSISTED_BOOKING',
            resource: 'Appointment',
            resourceId: appointment._id,
            details: {
                citizenPhone: normalizedPhone,
                citizenName: `${citizen.firstName} ${citizen.fatherName}`,
                serviceId,
                appointmentDate,
                appointmentTime,
                staffNotes: notes,
                needsAssistance: Boolean(needsAssistance),
            },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
        });

        await invalidateProviderCaches(validService._id.toString());

        if (validService.providerUserId) {
            sendToUser(String(validService.providerUserId), 'provider-appointment-created', {
                appointmentId: appointment._id,
                serviceId: String(validService._id),
                queueNumber,
                assistedByStaff: true,
            });
        }
        sendToRole('STAFF', 'provider-appointment-created', {
            appointmentId: appointment._id,
            serviceId: String(validService._id),
            queueNumber,
            assistedByStaff: true,
        });

        res.json({
            success: true,
            appointment: {
                id: appointment._id,
                queueNumber,
                appointmentDate: dateOnly,
                appointmentTime,
                service: validService.name,
                citizen: {
                    name: noPhone ? patientName : `${citizen.firstName} ${citizen.fatherName}`,
                    phone: normalizedPhone || null,
                },
                patientName: appointment.patientName ?? null,
                cardNumber: appointment.cardNumber ?? null,
                priority: appointment.priority ?? null,
                status: appointment.status,
                bookingReference: appointment._id.toString().slice(-8).toUpperCase(),
            },
            message: `Appointment booked. Queue number ${formatTicket(queueNumber)}.`,
        });
    } catch (error: any) {
        console.error('[Staff-Assisted Booking] Error:', error);
        res.status(500).json({
            error: 'Failed to create appointment',
            message: error.message || 'Unknown error',
        });
    }
};


/**
 * Staff fill in what the card room and triage know: the clinic's card number,
 * a priority (elderly, pregnant, disability, emergency) or who the patient is
 * when the phone belongs to a relative. Fields left out are left alone; null
 * or an empty string clears one.
 */
export const updateAppointmentDetails = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id, req.user.role);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status).json(validation.errorResponse!.json);
        }

        const set: Record<string, unknown> = {};
        const unset: Record<string, 1> = {};
        const apply = (field: string, value: unknown) => {
            if (value === undefined) return;
            if (value === null || value === '') unset[field] = 1;
            else set[field] = value;
        };

        const { priority, cardNumber, patientName } = req.body ?? {};
        if (priority !== undefined && priority !== null && priority !== '' && !PRIORITIES.includes(priority)) {
            return res.status(400).json({ message: `priority must be one of ${PRIORITIES.join(', ')}` });
        }
        apply('priority', priority);
        apply('cardNumber', cardNumber === undefined || cardNumber === null ? cardNumber : cleanText(cardNumber, 40) ?? '');
        apply('patientName', patientName === undefined || patientName === null ? patientName : cleanText(patientName, 80) ?? '');

        if (Object.keys(set).length === 0 && Object.keys(unset).length === 0) {
            return res.status(400).json({ message: 'Nothing to update' });
        }

        const updated = await Appointment.findOneAndUpdate(
            { _id: validation.appointmentId, status: { $in: UNCOMPLETED_STATUSES } },
            { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) },
            { returnDocument: 'after', runValidators: true }
        );
        if (!updated) return res.status(400).json({ message: 'Only an active appointment can be changed' });

        sendQueueUpdate(String(updated.serviceId));
        await logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_UPDATE', 'Appointment', updated._id, { set, unset: Object.keys(unset) });
        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

/**
 * Where a ticket can be sent next: the other active services of the same
 * business, so reception can pass a patient to triage, the doctor, the lab or
 * the pharmacy. Staff may send to a service they don't run themselves.
 */
export const getTransferTargets = async (req: AuthRequest, res: Response) => {
    try {
        const scope = await loadProviderScope(req.user.id, req.user.role);
        if (!scope) return res.status(403).json({ message: 'Provider assignment required' });
        const own = await Service.find({ _id: { $in: scope.serviceIds } }).select('providerUserId').lean();
        const providers = [...new Set(own.map(sv => String(sv.providerUserId)).filter(Boolean))];
        const targets = await Service.find({
            providerUserId: { $in: providers },
            deletedAt: null,
            status: 'ACTIVE',
        }).select('name category startTime endTime slotInterval availableDays').sort({ name: 1 }).lean();
        // Hours and days too, so a follow-up is only offered when the room is open
        res.json(targets.map((sv: any) => ({
            _id: sv._id, name: sv.name, category: sv.category,
            startTime: sv.startTime, endTime: sv.endTime, slotInterval: sv.slotInterval, availableDays: sv.availableDays,
        })));
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

/**
 * The doctor books the patient's next visit during this one ("come back in a
 * week for a check-up"): same patient, same card, a room of the same clinic.
 * Without a time the patient joins that day's line at opening, in number order.
 */
export const bookFollowUp = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id, req.user.role);
        if (!validation.valid) return res.status(validation.errorResponse!.status).json(validation.errorResponse!.json);
        const source: any = await Appointment.findById(validation.appointmentId)
            .select('userId serviceId patientName cardNumber').lean();
        if (!source) return res.status(404).json({ message: 'Appointment not found' });

        const date = String(req.body?.date ?? '');
        const today = ethiopianDateOf(new Date());
        const yearAhead = ethiopianDateOf(new Date(Date.now() + 366 * 864e5));
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date <= today || date > yearAhead) {
            return res.status(400).json({ error: 'BAD_DATE', message: 'Pick a day after today, within a year.' });
        }

        const [from, target]: any[] = await Promise.all([
            Service.findById(source.serviceId).select('providerUserId').lean(),
            Service.findById(req.body?.serviceId || source.serviceId)
                .select('name providerUserId providerName subCity woreda status deletedAt availableDays startTime endTime slotInterval deskCount').lean(),
        ]);
        if (!from || !target || target.deletedAt || target.status !== 'ACTIVE' || String(target.providerUserId) !== String(from.providerUserId)) {
            return res.status(400).json({ message: 'Choose an open room of this clinic' });
        }
        const weekday = new Date(`${date}T12:00:00.000+03:00`).getUTCDay();
        if (Array.isArray(target.availableDays) && target.availableDays.length > 0 && !target.availableDays.includes(weekday)) {
            return res.status(400).json({ error: 'CLOSED_DAY', message: `${target.name} is closed that day.` });
        }

        const opens = target.startTime || '08:00';
        const time = req.body?.time ? String(req.body.time) : opens;
        if (!/^\d{2}:\d{2}$/.test(time) || time < opens || (target.endTime && time >= target.endTime)) {
            return res.status(400).json({ error: 'BAD_TIME', message: 'Pick a time within opening hours.' });
        }
        const at = new Date(`${date}T${time}:00.000+03:00`);
        // An exact time takes a slot like any booking; "at opening" queues by number
        if (req.body?.time) {
            const taken = await Appointment.countDocuments({
                serviceId: target._id,
                appointmentDate: at.toISOString(),
                status: { $in: UNCOMPLETED_STATUSES },
            });
            if (taken >= (target.deskCount || 1)) {
                return res.status(409).json({ error: 'SLOT_FULL', message: 'That time is taken. Pick another, or leave the time open.' });
            }
        }

        const dupe: any = await Appointment.findOne({
            userId: source.userId,
            patientName: samePatient(source.patientName),
            appointmentDate: {
                $gte: new Date(`${date}T00:00:00.000+03:00`).toISOString(),
                $lte: new Date(`${date}T23:59:59.999+03:00`).toISOString(),
            },
            status: { $in: UNCOMPLETED_STATUSES },
        }).select('queueNumber').lean();
        if (dupe) {
            return res.status(409).json({ error: 'ALREADY_BOOKED', message: 'This patient already has a visit that day.', queueNumber: dupe.queueNumber });
        }

        const appointment = await Appointment.create({
            userId: source.userId,
            serviceId: target._id,
            appointmentDate: at.toISOString(),
            appointmentTime: time,
            queueNumber: await nextTicketNumber(target.providerUserId, date),
            status: 'SCHEDULED',
            bookingType: 'APPOINTMENT',
            assistedByStaff: req.user.id,
            followUpOf: source._id,
            providerName: target.providerName,
            subCity: target.subCity,
            woreda: target.woreda,
            slotInterval: target.slotInterval || 30,
            patientName: source.patientName,
            cardNumber: source.cardNumber,
        });

        invalidateProviderCaches(String(target.providerUserId));
        void notifyFollowUp(appointment._id, 'booked').catch(err => console.error('[follow-up] notify error:', err.message));
        await logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_FOLLOW_UP', 'Appointment', appointment._id, { followUpOf: String(source._id), date, time });

        res.status(201).json({
            _id: appointment._id,
            queueNumber: appointment.queueNumber,
            date,
            time: req.body?.time ? time : null,
            dateText: formatEthiopianDateForSMS(appointment.appointmentDate),
            service: { _id: target._id, name: target.name },
        });
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

/**
 * Patients sent on from one of the caller's rooms today who are now in a room
 * the caller doesn't see: where each one is, so the doctor waiting on a lab
 * result can tell whether the patient is still waiting, being seen, or done.
 */
export const sentOnToday = async (req: AuthRequest, res: Response) => {
    try {
        const scope = await loadProviderScope(req.user.id, req.user.role);
        if (!scope) return res.status(403).json({ message: 'Provider assignment required' });
        const mine = scope.serviceIds.map(id => new mongoose.Types.ObjectId(String(id)));
        const today = ethiopianDateOf(new Date());
        const list = await Appointment.find({
            appointmentDate: {
                $gte: new Date(`${today}T00:00:00.000+03:00`).toISOString(),
                $lte: new Date(`${today}T23:59:59.999+03:00`).toISOString(),
            },
            'transfers.from': { $in: mine },
            serviceId: { $nin: mine },
            status: { $in: ['WAITING', 'SERVING', 'COMPLETED', 'MISSED', 'MISSED_TIMEOUT'] },
        })
            .select('queueNumber patientName cardNumber status serviceId assignedDeskNumber transfers updatedAt userId')
            .populate('serviceId', 'name category deskLabels')
            .populate('userId', 'firstName fatherName')
            .sort({ updatedAt: -1 })
            .limit(50)
            .lean();

        res.json(list.map((a: any) => {
            const lastFromMine = [...(a.transfers ?? [])].reverse().find((tr: any) => mine.some(id => id.equals(tr.from)));
            return {
                _id: a._id,
                queueNumber: a.queueNumber,
                name: a.patientName || [a.userId?.firstName, a.userId?.fatherName].filter(Boolean).join(' '),
                cardNumber: a.cardNumber,
                status: a.status,
                service: a.serviceId ? { _id: a.serviceId._id, name: a.serviceId.name, category: a.serviceId.category, deskLabels: a.serviceId.deskLabels } : null,
                assignedDeskNumber: a.assignedDeskNumber,
                sentAt: lastFromMine?.at,
            };
        }));
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

/**
 * Send a patient on to another service of the same business (triage ->
 * doctor -> lab -> pharmacy). They keep their ticket number, which is unique
 * across the business for the day, and join the new line in number order.
 */
export const transferAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id, req.user.role);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status).json(validation.errorResponse!.json);
        }
        const appt = await Appointment.findById(validation.appointmentId).select('serviceId appointmentDate status').lean();
        if (!appt) return res.status(404).json({ message: 'Appointment not found' });
        const dayCheck = assertAppointmentIsToday(appt.appointmentDate);
        if (!dayCheck.ok) return res.status(dayCheck.status).json({ message: dayCheck.message });

        const targetId = String(req.body?.serviceId ?? '');
        if (targetId === String(appt.serviceId)) {
            return res.status(400).json({ message: 'Already in this service' });
        }
        const [source, target] = await Promise.all([
            Service.findById(appt.serviceId).select('providerUserId').lean(),
            Service.findById(targetId).select('providerUserId name category deletedAt status').lean(),
        ]);
        if (!source || !target || (target as any).deletedAt || (target as any).status !== 'ACTIVE'
            || String(target.providerUserId) !== String(source.providerUserId)) {
            return res.status(400).json({ message: 'Choose another active service of this business' });
        }

        const updated = await Appointment.findOneAndUpdate(
            { _id: appt._id, serviceId: appt.serviceId, status: { $in: ['WAITING', 'SERVING'] } },
            {
                serviceId: target._id,
                status: 'WAITING',
                rejoinedAt: new Date(),
                $unset: { assignedDeskNumber: 1, calledAt: 1, arrivedAt: 1, onHoldSince: 1 },
                $push: { transfers: { from: appt.serviceId, to: target._id, at: new Date(), by: req.user.id } },
            },
            { returnDocument: 'after', runValidators: true }
        );
        if (!updated) return res.status(400).json({ message: 'Only a waiting or called ticket can be sent on' });

        sendQueueUpdate(String(appt.serviceId));
        sendQueueUpdate(String(target._id));
        sendToUser(String(updated.userId), 'appointment-transferred', {
            appointmentId: updated._id,
            serviceId: String(target._id),
            serviceName: target.name,
        });
        if (source.providerUserId) invalidateProviderCaches(String(source.providerUserId));

        void (async () => {
            try {
                const user = await User.findById(updated.userId).select('telegramChatId preferredLanguage').lean() as any;
                if (!user?.telegramChatId) return;
                const n = formatTicket(updated.queueNumber);
                const text = user.preferredLanguage === 'en'
                    ? `➡️ Please go to <b>${target.name}</b>.\n🎫 Your number stays <b>${n}</b>.`
                    : `➡️ እባክዎ ወደ <b>${target.name}</b> ይሂዱ።\n🎫 ቁጥርዎ <b>${n}</b> ነው።`;
                await sendTelegramMessage(user.telegramChatId, text, 'HTML');
            } catch (err: any) {
                console.error('[transfer] notify error:', err.message);
            }
        })();

        await logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_TRANSFER', 'Appointment', updated._id, { from: String(appt.serviceId), to: targetId });
        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};
