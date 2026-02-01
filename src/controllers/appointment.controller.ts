import {Request, Response} from 'express';
import Appointment from '../models/Appointment.js';
import Service from '../models/Service.js';
import User from '../models/User.js';
import WalletTransaction from '../models/WalletTransaction.js';
import Payment from '../models/Payment.js';
import {
    DEFAULT_PAGE_LIMIT,
    LAST_MINUTE_CANCEL_FEE,
    LAST_MINUTE_CANCEL_WINDOW_HOURS,
    NO_SHOW_FEE
} from '../config/env.js';
import {sendToUser} from '../utils/eventBus.js';
import {sendQueueUpdate} from '../utils/publicQueueBus.js';
import {logAudit, getClientIp} from '../utils/audit.js';
import {refundPayment} from '../services/chapa.service.js';
import {queueService} from '../services/queue.service.js';
import {FinancialService} from '../services/financial.service.js';
import {invalidateProviderCaches} from '../utils/providerQueries.js';
import {cacheService} from '../services/cache.service.js';

interface AuthRequest extends Request { user?: any }

const UNCOMPLETED_STATUSES = ['WAITING', 'SERVING'];
const ADDIS_WEEKDAY_MAP: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6
};

const getAddisAbabaDay = (isoDate: string) => {
    try {
        const formatter = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Addis_Ababa', weekday: 'short' });
        const label = formatter.format(new Date(isoDate));
        if (label in ADDIS_WEEKDAY_MAP) {
            return ADDIS_WEEKDAY_MAP[label];
        }
    } catch (error) {
        // Fall back to server time if the timezone formatter fails.
    }
    return new Date(isoDate).getDay();
};

const getAddisAbabaMinutes = (isoDate: string) => {
    try {
        const formatter = new Intl.DateTimeFormat('en-US', {
            timeZone: 'Africa/Addis_Ababa',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        });
        const parts = formatter.formatToParts(new Date(isoDate));
        const hourPart = parts.find(part => part.type === 'hour')?.value;
        const minutePart = parts.find(part => part.type === 'minute')?.value;
        const hours = Number(hourPart);
        const minutes = Number(minutePart);
        if (Number.isFinite(hours) && Number.isFinite(minutes)) {
            return hours * 60 + minutes;
        }
    } catch (error) {
        // Fall back to server time if timezone formatting fails.
    }
    const fallback = new Date(isoDate);
    return fallback.getHours() * 60 + fallback.getMinutes();
};

const parseTimeToMinutes = (value?: string) => {
    if (!value) return null;
    const match = value.match(/^(\d{2}):(\d{2})$/);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return hours * 60 + minutes;
};

const getServiceSlotWindow = (service: any) => {
    const startTime = service.startTime || '08:00';
    const endTime = service.endTime || '17:00';
    const startMinutes = parseTimeToMinutes(startTime);
    const endMinutes = parseTimeToMinutes(endTime);
    if (startMinutes === null || endMinutes === null || endMinutes <= startMinutes) {
        return null;
    }
    return { startMinutes, endMinutes, startTime, endTime };
};

const loadProviderScope = async (userId: string) => {
    const user = await User.findById(userId).select('assignedServiceId assignedServiceIds assignedSubCity assignedWoreda');
    if (!user) {
        return null;
    }
    const serviceIds = Array.isArray(user.assignedServiceIds) && user.assignedServiceIds.length > 0
        ? user.assignedServiceIds
        : (user.assignedServiceId ? [user.assignedServiceId] : []);
    if (serviceIds.length === 0 || !user.assignedSubCity || !user.assignedWoreda) {
        return null;
    }
    return {
        serviceIds,
        subCity: user.assignedSubCity,
        woreda: user.assignedWoreda
    };
};

const getUserAgent = (req: Request) => {
    const value = req.headers['user-agent'];
    return typeof value === 'string' ? value : Array.isArray(value) ? value[0] : undefined;
};

const getParamAsString = (value: string | string[] | undefined) => {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value[0];
    return undefined;
};


export const createAppointment = async (req: AuthRequest, res: Response) => {
    const { appointmentDate, serviceId, slotInterval } = req.body;
    
    // Prevent user from booking the same service twice in upcoming days
    const nowIso = new Date().toISOString();
    const existingUserBooking = await Appointment.findOne({
        userId: req.user.id,
        serviceId,
        appointmentDate: { $gte: nowIso },
        status: { $in: UNCOMPLETED_STATUSES }
    });
    if (existingUserBooking) {
        return res.status(400).json({ message: 'You already have an upcoming appointment for this service. Please cancel it first.' });
    }

    const service = await Service.findById(serviceId);
    if (!service) {
        return res.status(404).json({ message: 'Service not found' });
    }
    if (service.deletedAt) {
        return res.status(400).json({ message: 'Service is no longer available' });
    }
    if (service.status !== 'ACTIVE') {
        return res.status(400).json({ message: 'Service is not active' });
    }

    const requestedSlotInterval = slotInterval || service.slotInterval || 30;
    const requestedStart = new Date(appointmentDate);
    if (Number.isNaN(requestedStart.getTime())) {
        return res.status(400).json({ message: 'Invalid appointment date' });
    }

    const requestedDatePart = appointmentDate.split('T')[0];
    const startOfDay = `${requestedDatePart}T00:00:00.000Z`;
    const endOfDay = `${requestedDatePart}T23:59:59.999Z`;
    const existingUserAppointments = await Appointment.find({
        userId: req.user.id,
        appointmentDate: { $gte: startOfDay, $lt: endOfDay },
        status: { $in: UNCOMPLETED_STATUSES }
    });

    const requestedEnd = new Date(requestedStart.getTime() + requestedSlotInterval * 60 * 1000);
    const overlapping = existingUserAppointments.some(existingAppointment => {
        const existingStart = new Date(existingAppointment.appointmentDate);
        const existingInterval = existingAppointment.slotInterval || 30;
        const existingEnd = new Date(existingStart.getTime() + existingInterval * 60 * 1000);
        return requestedStart < existingEnd && existingStart < requestedEnd;
    });

    if (overlapping) {
        return res.status(400).json({ message: 'You already have an overlapping appointment.' });
    }

    if (Array.isArray((service as any).availableDays) && (service as any).availableDays.length > 0) {
        const day = getAddisAbabaDay(appointmentDate);
        if (!(service as any).availableDays.includes(day)) {
            return res.status(400).json({ message: 'Selected date is not available for this service' });
        }
    }

    const slotWindow = getServiceSlotWindow(service);
    if (!slotWindow) {
        return res.status(400).json({ message: 'Service hours are not configured correctly' });
    }
    const requestedMinutes = getAddisAbabaMinutes(appointmentDate);
    if (requestedMinutes < slotWindow.startMinutes || requestedMinutes > slotWindow.endMinutes) {
        return res.status(400).json({ message: 'Selected time is outside service hours' });
    }

    return res.status(410).json({
        error: 'ENDPOINT_DEPRECATED',
        message: 'This endpoint is deprecated. Please use POST /payments/initialize-payment to book appointments.',
        migrationNote: 'All bookings now go through Chapa payment gateway with debt tracking.',
        newEndpoint: '/api/payments/initialize-payment'
    });
};

export const getAllAppointments = async (req: AuthRequest, res: Response) => {
    try {
        const { serviceId, date, activeOnly, page, limit, status, startDate, endDate } = req.query;
        const query: any = {};
        const normalizedLimit = Math.min(100, Math.max(1, Number(limit) || DEFAULT_PAGE_LIMIT));

        if (serviceId) query.serviceId = serviceId;
        if (date) {
            const dateStr = String(date);
            const startOfDay = `${dateStr}T00:00:00.000Z`;
            const endOfDay = `${dateStr}T23:59:59.999Z`;
            query.appointmentDate = { $gte: startOfDay, $lt: endOfDay };
        }
        if (startDate || endDate) {
            const start = startDate ? `${startDate}T00:00:00.000Z` : undefined;
            const end = endDate ? `${endDate}T23:59:59.999Z` : undefined;
            query.appointmentDate = {
                ...(start ? { $gte: start } : {}),
                ...(end ? { $lte: end } : {})
            };
        }
        if (req.user.role === 'CUSTOMER') {
            query.userId = req.user.id;
        } else if (req.user.role === 'PROVIDER') {
            // Providers see appointments for their own services
            const services = await Service.find({ providerUserId: req.user.id, deletedAt: null }).select('_id');
            const serviceIds = services.map(s => s._id);
            if (serviceIds.length === 0) {
                return res.json({ items: [], total: 0, page: 1, limit: normalizedLimit });
            }
            query.serviceId = { $in: serviceIds };
        } else {
            // Staff or Admin
            const scope = await loadProviderScope(req.user.id);
            if (!scope) {
                return res.status(403).json({ message: 'Provider assignment required' });
            }
            query.serviceId = { $in: scope.serviceIds };
            if (scope.subCity) query.subCity = scope.subCity;
            if (scope.woreda) query.woreda = scope.woreda;
        }
        if (activeOnly === '1' || activeOnly === 'true') {
            query.status = { $in: UNCOMPLETED_STATUSES };
        }
        if (status) {
            const normalized = String(status)
                .split(',')
                .map(s => s.trim())
                .filter(Boolean);
            if (normalized.length > 0) {
                query.status = { $in: normalized };
            }
        }

        const normalizedPage = Math.max(1, Number(page) || 1);

        if (page || limit) {
            const [items, total] = await Promise.all([
                Appointment.find(query)
                    .sort({ appointmentDate: -1 })
                    .skip((normalizedPage - 1) * normalizedLimit)
                    .limit(normalizedLimit)
                    .populate('serviceId', 'name providerName subCity woreda bookingFee slotInterval category')
                    .populate('userId', 'firstName fatherName grandfatherName phone fin profilePicture')
                    .lean(),
                Appointment.countDocuments(query)
            ]);
            return res.json({
                items,
                total,
                page: normalizedPage,
                limit: normalizedLimit
            });
        }

        const list = await Appointment.find(query)
            .sort({ appointmentDate: -1 })
            .populate('serviceId', 'name providerName subCity woreda bookingFee slotInterval category')
            .populate('userId', 'firstName fatherName grandfatherName phone fin profilePicture')
            .lean();
        res.json(list);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const todayAppointments = async (req: AuthRequest, res: Response) => {
    try {
        const { date } = req.query;
        const query: any = {};
        if (date) {
            const dateStr = String(date);
            const startOfDay = `${dateStr}T00:00:00.000Z`;
            const endOfDay = `${dateStr}T23:59:59.999Z`;
            query.appointmentDate = { $gte: startOfDay, $lt: endOfDay };
        }

        // If not admin/staff, only show own appointments
        if (req.user.role === 'CUSTOMER') {
            query.userId = req.user.id;
        } else if (req.user.role === 'PROVIDER') {
            // Providers see appointments for their own services
            const services = await Service.find({ providerUserId: req.user.id, deletedAt: null }).select('_id');
            const serviceIds = services.map(s => s._id);
            if (serviceIds.length === 0) {
                return res.json([]);
            }
            query.serviceId = { $in: serviceIds };
        } else {
            // Staff or Admin
            const scope = await loadProviderScope(req.user.id);
            if (!scope) {
                return res.status(403).json({ message: 'Provider assignment required' });
            }
            query.serviceId = { $in: scope.serviceIds };
            if (scope.subCity) query.subCity = scope.subCity;
            if (scope.woreda) query.woreda = scope.woreda;
        }

        const list = await Appointment.find(query)
            .populate('serviceId', 'name providerName subCity woreda bookingFee slotInterval category')
            .populate('userId', 'firstName fatherName grandfatherName phone fin profilePicture')
            .lean();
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
            const scope = await loadProviderScope(req.user.id);
            if (!scope) {
                return res.status(403).json({ message: 'Provider assignment required' });
            }
            const allowed = scope.serviceIds.some(id => String(id) == String(serviceId));
            if (!allowed) {
                return res.status(403).json({ message: 'Forbidden' });
            }
        }

        // Try cache first (very short TTL to prevent stale data)
        const dateString = new Date().toISOString().split('T')[0]; // Today's date for cache key
        const cached = await cacheService.getAvailability(String(serviceId), dateString);
        if (cached) {
            return res.json(cached);
        }

        // Get confirmed appointments and active payment reservations in parallel
        const now = new Date();
        const [appointments, reservedPayments] = await Promise.all([
            Appointment.find({
                serviceId,
                status: { $in: UNCOMPLETED_STATUSES }
            }).select('appointmentDate').lean(),
            Payment.find({
                'appointmentData.serviceId': serviceId,
                status: 'PENDING',
                reservedUntil: { $gt: now }
            }).select('appointmentData.appointmentDate').lean()
        ]);

        // Combine both lists - include reserved slots so frontend shows them as taken
        const reserved = reservedPayments.map(p => ({
            appointmentDate: p.appointmentData.appointmentDate,
            _reserved: true  // Mark as reserved (not confirmed yet)
        }));

        const result = [...appointments, ...reserved];

        // Cache for 2 minutes (very short to prevent stale data)
        await cacheService.setAvailability(String(serviceId), dateString, result);

        res.json(result);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const serveAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const appointmentId = getParamAsString(req.params.id);
        if (!appointmentId) {
            return res.status(400).json({ message: 'Appointment ID is required' });
        }
         // Validate staff access
        const hasAccess = await queueService.validateStaffAccess(req.user.id, appointmentId);
        if (!hasAccess) {
            return res.status(403).json({ message: 'You do not have access to this appointment' });
        }

        // Get staff desk number
        const staff = await User.findById(req.user.id).select('assignedDeskNumber');

        // Use service layer for business logic
        const updated = await queueService.serveAppointment(
            appointmentId,
             req.user.id,
             staff?.assignedDeskNumber
         );

        // Invalidate provider caches after status change
        const service = await Service.findById(updated.serviceId).select('providerUserId');
        if (service) {
            await invalidateProviderCaches(String(service.providerUserId));
        }

        // Log audit trail
        await logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'APPOINTMENT_SERVE',
            resource: 'Appointment',
            resourceId: updated._id,
            details: { deskNumber: staff?.assignedDeskNumber },
            ip: getClientIp(req),
            userAgent: getUserAgent(req)
        });

        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const requeueAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const appointmentId = getParamAsString(req.params.id);
        if (!appointmentId) {
            return res.status(400).json({ message: 'Appointment ID is required' });
        }
         // Validate staff access
        const hasAccess = await queueService.validateStaffAccess(req.user.id, appointmentId);
        if (!hasAccess) {
            return res.status(403).json({ message: 'You do not have access to this appointment' });
        }

        // Use service layer for business logic
        const updated = await queueService.requeueAppointment(appointmentId);

        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const completeAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const appointmentId = getParamAsString(req.params.id);
        if (!appointmentId) {
            return res.status(400).json({ message: 'Appointment ID is required' });
        }
         // Validate staff access
        const hasAccess = await queueService.validateStaffAccess(req.user.id, appointmentId);
        if (!hasAccess) {
            return res.status(403).json({ message: 'You do not have access to this appointment' });
        }

        // Use service layer for business logic
        const updated = await queueService.completeAppointment(appointmentId);

        // Invalidate provider caches after completion
        const service = await Service.findById(updated.serviceId).select('providerUserId');
        if (service) {
            await invalidateProviderCaches(String(service.providerUserId));
        }

        // Log audit trail
        await logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'APPOINTMENT_COMPLETE',
            resource: 'Appointment',
            resourceId: updated._id,
            ip: getClientIp(req),
            userAgent: getUserAgent(req)
        });

        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const missAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const appointmentId = getParamAsString(req.params.id);
        if (!appointmentId) {
            return res.status(400).json({ message: 'Appointment ID is required' });
        }
         // Validate staff access
        const hasAccess = await queueService.validateStaffAccess(req.user.id, appointmentId);
        if (!hasAccess) {
            return res.status(403).json({ message: 'You do not have access to this appointment' });
        }

        // Use service layer for business logic (includes transaction, debt, notifications)
        const updated = await queueService.missAppointment(appointmentId);

        // Invalidate provider caches after miss
        const service = await Service.findById(updated.serviceId).select('providerUserId');
        if (service) {
            await invalidateProviderCaches(String(service.providerUserId));
        }

        // Log audit trail
        await logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'APPOINTMENT_MISS',
            resource: 'Appointment',
            resourceId: updated._id,
            details: { debtAdded: NO_SHOW_FEE },
            ip: getClientIp(req),
            userAgent: getUserAgent(req)
        });

        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const releaseAppointment = async (req: AuthRequest, res: Response) => {
    const appointmentId = getParamAsString(req.params.id);
    if (!appointmentId) {
        return res.status(400).json({ message: 'Appointment ID is required' });
    }

    const appointment = await Appointment.findById(appointmentId);
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });

    // Validate timing - cannot release before appointment time
    const appointmentTime = new Date(appointment.appointmentDate).getTime();
    if (Number.isFinite(appointmentTime) && Date.now() < appointmentTime) {
        return res.status(400).json({ message: 'Cannot release appointment before appointment time' });
    }

    // Staff release - no penalty added
    appointment.status = 'CANCELLED';
    appointment.cancelledByRole = 'STAFF';
    appointment.cancelledAt = new Date();
    appointment.cancellationReason = req.body.reason || 'Released by staff without penalty';
    await appointment.save();

    // Invalidate provider caches after release
    const service = await Service.findById(appointment.serviceId).select('providerUserId');
    if (service) {
        await invalidateProviderCaches(String(service.providerUserId));
    }

    sendQueueUpdate(String(appointment.serviceId));

    await logAudit({
        userId: req.user.id,
        userRole: req.user.role,
        action: 'APPOINTMENT_CANCEL',
        resource: 'Appointment',
        resourceId: appointment._id,
        details: { reason: appointment.cancellationReason, noPenalty: true, releasedByStaff: true },
        ip: getClientIp(req),
        userAgent: getUserAgent(req)
    });

    sendToUser(String(appointment.userId), 'appointment-released', {
        appointmentId: appointment._id,
        message: 'Your appointment was released without penalty'
    });

    res.json({
        ...appointment.toObject(),
        message: 'Appointment released without penalty'
    });
};

export const cancelAppointment = async (req: AuthRequest, res: Response) => {
    const appointmentId = getParamAsString(req.params.id);
    if (!appointmentId) {
        return res.status(400).json({ message: 'Appointment ID is required' });
    }

    const appointment = await Appointment.findById(appointmentId);
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });
    if (appointment.userId.toString() !== req.user.id) {
        return res.status(403).json({ message: 'Forbidden' });
    }
    if (!['WAITING', 'SERVING'].includes(appointment.status)) {
        return res.status(400).json({ message: 'Appointment cannot be cancelled' });
    }

    const appointmentTime = new Date(appointment.appointmentDate).getTime();
    const nowTime = Date.now();
    const hoursUntil = (appointmentTime - nowTime) / (1000 * 60 * 60);
    const isLastMinute = Number.isFinite(hoursUntil) && hoursUntil <= LAST_MINUTE_CANCEL_WINDOW_HOURS;

    if (isLastMinute) {
        // Late cancellation - add debt, keep booking fee
        await User.findByIdAndUpdate(req.user.id, {
            $inc: { walletDebt: LAST_MINUTE_CANCEL_FEE }
        });

        await WalletTransaction.create({
            userId: req.user.id,
            appointmentId: appointment._id,
            type: 'DEBT',
            reason: 'LATE_CANCEL_FEE',
            amount: LAST_MINUTE_CANCEL_FEE,
            debtAmount: LAST_MINUTE_CANCEL_FEE
        });

        // Calculate shares for provider payout
        const { platformShare, providerShare } = FinancialService.calculateNoShowSplit(LAST_MINUTE_CANCEL_FEE);
        appointment.penaltyType = 'LATE_CANCEL';
        appointment.platformShare = platformShare;
        appointment.providerShare = providerShare;

        sendToUser(String(req.user.id), 'debt-added', {
            appointmentId: appointment._id,
            amount: LAST_MINUTE_CANCEL_FEE,
            reason: 'Late cancellation fee (less than 12 hours notice)',
            bookingFeeKept: appointment.bookingFee
        });
    } else {
        // Early cancellation - process Chapa refund
        const payment = await Payment.findOne({
            appointmentId: appointment._id,
            status: 'COMPLETED'
        });

        if (payment && payment.bookingFee > 0) {
            try {
                // Call Chapa refund API
                const refundResponse = await refundPayment(
                    payment.chapaReference,
                    payment.bookingFee,
                    'Early cancellation - more than 12 hours notice'
                );

                // Update payment status
                payment.status = 'REFUNDED';
                payment.refundedAt = new Date();
                payment.refundReference = refundResponse.data.refund_id || refundResponse.data.tx_ref;
                await payment.save();

                // Create wallet transaction record
                await WalletTransaction.create({
                    userId: req.user.id,
                    appointmentId: appointment._id,
                    type: 'REFUND',
                    reason: 'EARLY_CANCEL_REFUND',
                    amount: payment.bookingFee,
                    chapaReference: payment.chapaReference,
                    description: 'Booking fee refunded via Chapa'
                });

                sendToUser(String(req.user.id), 'refund-processed', {
                    appointmentId: appointment._id,
                    amount: payment.bookingFee,
                    message: `Your refund of ${payment.bookingFee}br has been processed via Chapa`
                });

                console.log(`Refund processed for appointment ${appointment._id}: ${payment.bookingFee}br`);
            } catch (error: any) {
                console.error('Chapa refund error:', error.message);

                // If Chapa refund fails, create pending refund record
                await WalletTransaction.create({
                    userId: req.user.id,
                    appointmentId: appointment._id,
                    type: 'REFUND',
                    reason: 'EARLY_CANCEL_REFUND',
                    amount: payment.bookingFee,
                    description: `Refund pending - Chapa API error: ${error.message}`
                });

                sendToUser(String(req.user.id), 'refund-pending', {
                    appointmentId: appointment._id,
                    amount: payment.bookingFee,
                    message: 'Your refund is being processed. It may take 3-5 business days.'
                });
            }
        }
    }

    appointment.status = 'CANCELLED';
    appointment.cancelledByRole = 'CUSTOMER';
    appointment.cancelledAt = new Date();
    await appointment.save();

    // Invalidate capacity and availability caches immediately
    const dateString = typeof appointment.appointmentDate === 'string'
        ? appointment.appointmentDate.split('T')[0]
        : (appointment.appointmentDate as Date).toISOString().split('T')[0];
    await Promise.all([
        cacheService.resetCapacity(appointment.serviceId.toString(), dateString),
        cacheService.invalidateAvailability(appointment.serviceId.toString(), dateString)
    ]);

    // Invalidate provider caches after cancellation
    const service = await Service.findById(appointment.serviceId).select('providerUserId');
    if (service) {
        await invalidateProviderCaches(String(service.providerUserId));
    }

    sendQueueUpdate(String(appointment.serviceId));

    await logAudit({
        userId: req.user.id,
        userRole: req.user.role,
        action: 'APPOINTMENT_CANCEL',
        resource: 'Appointment',
        resourceId: appointment._id,
        details: { isLastMinute, feeCharged: isLastMinute ? LAST_MINUTE_CANCEL_FEE : 0, refunded: !isLastMinute },
        ip: getClientIp(req),
        userAgent: getUserAgent(req)
    });

    res.json({
        appointment,
        feeCharged: isLastMinute ? LAST_MINUTE_CANCEL_FEE : 0,
        refunded: !isLastMinute ? (appointment.bookingFee || 0) : 0
    });
};


