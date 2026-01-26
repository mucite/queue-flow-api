import {Request, Response} from 'express';
import Appointment from '../models/Appointment';
import Service from '../models/Service';
import User from '../models/User';
import WalletTransaction from '../models/WalletTransaction';
import AppointmentSlot from '../models/AppointmentSlot';
import BookingFeeRequest from '../models/BookingFeeRequest';
import PenaltyRequest from '../models/PenaltyRequest';
import {
    DEFAULT_PAGE_LIMIT,
    LAST_MINUTE_CANCEL_FEE,
    LAST_MINUTE_CANCEL_WINDOW_HOURS,
    NO_SHOW_FEE,
    PLATFORM_NO_SHOW_SHARE,
    PROVIDER_NO_SHOW_SHARE
} from '../config/env';
import {sendToRole, sendToUser} from '../utils/eventBus';
import {sendQueueUpdate} from '../utils/publicQueueBus';
import {logAudit} from '../utils/audit';

interface AuthRequest extends Request { user?: any }

const UNCOMPLETED_STATUSES = ['WAITING', 'SERVING'];
const MIN_WALLET_BALANCE = 50;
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

const reserveSlot = async (serviceId: any, appointmentDate: string, capacity: number) => {
    const normalizedCapacity = Math.max(1, capacity);
    const updated = await AppointmentSlot.findOneAndUpdate(
        { serviceId, appointmentDate, bookedCount: { $lt: normalizedCapacity } },
        { $inc: { bookedCount: 1 }, $set: { capacity: normalizedCapacity } },
        { new: true }
    );

    if (updated) return true;

    const existing = await AppointmentSlot.findOne({ serviceId, appointmentDate });
    if (existing) return false;

    try {
        await AppointmentSlot.create({
            serviceId,
            appointmentDate,
            capacity: normalizedCapacity,
            bookedCount: 1
        });
        return true;
    } catch (error: any) {
        if (error?.code === 11000) {
            const retry = await AppointmentSlot.findOneAndUpdate(
                { serviceId, appointmentDate, bookedCount: { $lt: normalizedCapacity } },
                { $inc: { bookedCount: 1 }, $set: { capacity: normalizedCapacity } },
                { new: true }
            );
            return Boolean(retry);
        }
        throw error;
    }
};

const releaseSlotIfNeeded = async (appointment: any) => {
    if (!UNCOMPLETED_STATUSES.includes(appointment.status)) return;
    await AppointmentSlot.findOneAndUpdate(
        { serviceId: appointment.serviceId, appointmentDate: appointment.appointmentDate, bookedCount: { $gt: 0 } },
        { $inc: { bookedCount: -1 } }
    );
};

const releaseHoldIfNeeded = async (appointment: any) => {
    if (appointment.paymentStatus === 'HELD' && appointment.heldAmount && appointment.heldAmount > 0) {
        await User.findByIdAndUpdate(appointment.userId, {
            $inc: { walletBalance: appointment.heldAmount, walletHold: -appointment.heldAmount }
        });

        await WalletTransaction.create({
            userId: appointment.userId,
            appointmentId: appointment._id,
            type: 'RELEASE',
            reason: 'NO_SHOW_RELEASE',
            amount: appointment.heldAmount
        });

        appointment.paymentStatus = 'RELEASED';
    }
};

const applyNoShowSplit = (totalFee: number) => {
    const platformShare = Math.max(0, Math.min(totalFee, PLATFORM_NO_SHOW_SHARE));
    const remaining = Math.max(0, totalFee - platformShare);
    const providerBase = Math.max(0, Math.min(remaining, PROVIDER_NO_SHOW_SHARE));
    const providerShare = providerBase + Math.max(0, remaining - providerBase);
    return { platformShare, providerShare };
};

const createPenaltyRequest = async (appointment: any, amount: number, type: 'NO_SHOW' | 'LATE_CANCEL') => {
    if (amount <= 0) return null;
    const { platformShare, providerShare } = applyNoShowSplit(amount);
    const request = await PenaltyRequest.create({
        userId: appointment.userId,
        appointmentId: appointment._id,
        type,
        amount,
        platformShare,
        providerShare
    });
    sendToRole('ADMIN', 'penalty-request-created', {
        id: request._id,
        userId: request.userId,
        appointmentId: request.appointmentId,
        amount: request.amount,
        type: request.type,
        platformShare: request.platformShare,
        providerShare: request.providerShare
    });
    return request;
};

const releaseHoldWithFee = async (appointment: any, feeAmount: number) => {
    if (appointment.paymentStatus !== 'HELD' || !appointment.heldAmount || appointment.heldAmount <= 0) {
        return;
    }
    const normalizedFee = Math.max(0, Math.min(feeAmount, appointment.heldAmount));
    const refundAmount = appointment.heldAmount - normalizedFee;

    if (refundAmount > 0) {
        await User.findByIdAndUpdate(appointment.userId, {
            $inc: { walletBalance: refundAmount, walletHold: -refundAmount }
        });
        await WalletTransaction.create({
            userId: appointment.userId,
            appointmentId: appointment._id,
            type: 'RELEASE',
            reason: 'LATE_CANCEL_RELEASE',
            amount: refundAmount
        });
    }

    if (normalizedFee > 0) {
        await createPenaltyRequest(appointment, normalizedFee, 'LATE_CANCEL');
    }
};

export const createAppointment = async (req: AuthRequest, res: Response) => {
    const { appointmentDate, serviceId, providerName, subCity, woreda, slotInterval } = req.body;
    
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

    const bookingFee = service.bookingFee || 0;
    const noShowHold = NO_SHOW_FEE;
    const totalHold = bookingFee + noShowHold;
    const walletCheck = await User.findById(req.user.id).select('walletBalance');
    if (!walletCheck || (walletCheck.walletBalance ?? 0) < MIN_WALLET_BALANCE) {
        return res.status(400).json({ message: `Minimum wallet balance is ${MIN_WALLET_BALANCE}. Please top up your wallet.` });
    }
    const capacity = service.deskCount || 1;
    const slotReserved = await reserveSlot(service._id, appointmentDate, capacity);
    if (!slotReserved) {
        return res.status(400).json({ message: 'This slot is already fully booked.' });
    }

    let walletReserved = false;
    if (totalHold > 0) {
        const updatedUser = await User.findOneAndUpdate(
            { _id: req.user.id, walletBalance: { $gte: totalHold } },
            { $inc: { walletBalance: -totalHold, walletHold: totalHold } },
            { new: true }
        );
        if (!updatedUser) {
            await AppointmentSlot.findOneAndUpdate(
                { serviceId: service._id, appointmentDate, bookedCount: { $gt: 0 } },
                { $inc: { bookedCount: -1 } }
            );
            return res.status(400).json({ message: 'Insufficient wallet balance' });
        }
        walletReserved = true;
    }

    // Calculate how many slots are possible for this day
    const totalPossibleSlots = Math.floor((slotWindow.endMinutes - slotWindow.startMinutes) / requestedSlotInterval) + 1;

    const datePart = appointmentDate.split('T')[0];
    const dayStart = `${datePart}T00:00:00.000Z`;
    const dayEnd = `${datePart}T23:59:59.999Z`;
    const dayCount = await Appointment.countDocuments({
        appointmentDate: { $gte: dayStart, $lt: dayEnd },
        serviceId,
        status: { $in: UNCOMPLETED_STATUSES }
    });

    if (dayCount >= totalPossibleSlots * capacity) {
        return res.status(400).json({ message: 'This day is already fully booked for this service.' });
    }

    try {
        const appointment = await Appointment.create({
            userId: req.user.id,
            serviceId,
            appointmentDate,
            queueNumber: dayCount + 1,
            providerName,
            subCity,
            woreda,
            slotInterval,
            heldAmount: noShowHold,
            paymentStatus: noShowHold > 0 ? 'HELD' : 'NONE',
            bookingFee,
            bookingFeeStatus: bookingFee > 0 ? 'PENDING' : 'NONE'
        });

        if (bookingFee > 0) {
            const request = await BookingFeeRequest.create({
                userId: req.user.id,
                appointmentId: appointment._id,
                amount: bookingFee
            });
            sendToRole('ADMIN', 'booking-fee-request-created', {
                id: request._id,
                userId: request.userId,
                appointmentId: request.appointmentId,
                amount: request.amount
            });
        }
        if (noShowHold > 0) {
            await WalletTransaction.create({
                userId: req.user.id,
                appointmentId: appointment._id,
                type: 'HOLD',
                reason: 'NO_SHOW_HOLD',
                amount: noShowHold
            });
        }
        if (bookingFee > 0) {
            await WalletTransaction.create({
                userId: req.user.id,
                appointmentId: appointment._id,
                type: 'HOLD',
                reason: 'BOOKING_FEE_HOLD',
                amount: bookingFee
            });
        }

        await logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'APPOINTMENT_CREATE',
            resource: 'Appointment',
            resourceId: appointment._id,
            details: {
                serviceId,
                serviceName: service.name,
                appointmentDate,
                queueNumber: appointment.queueNumber
            },
            ip: req.ip,
            userAgent: req.headers['user-agent']
        });

        sendQueueUpdate(String(service._id));
        res.json(appointment);
    } catch (error: any) {
        if (walletReserved) {
            await User.findByIdAndUpdate(req.user.id, {
                $inc: { walletBalance: totalHold, walletHold: -totalHold }
            });
        }
        await AppointmentSlot.findOneAndUpdate(
            { serviceId: service._id, appointmentDate, bookedCount: { $gt: 0 } },
            { $inc: { bookedCount: -1 } }
        );
        if (error?.code === 11000) {
            return res.status(400).json({ message: 'This slot is already booked.' });
        }
        throw error;
    }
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
                    .sort({ appointmentDate: 1 })
                    .skip((normalizedPage - 1) * normalizedLimit)
                    .limit(normalizedLimit)
                    .populate('serviceId'),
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
            .sort({ appointmentDate: 1 })
            .populate('serviceId');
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
            .populate('serviceId')
            .populate('userId', 'firstName fatherName grandfatherName phone fin');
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

        const list = await Appointment.find({
            serviceId,
            status: { $in: UNCOMPLETED_STATUSES }
        }).select('appointmentDate');

        res.json(list);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const serveAppointment = async (req: AuthRequest, res: Response) => {
    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });
    const appointmentTime = new Date(appointment.appointmentDate).getTime();
    if (Number.isFinite(appointmentTime) && Date.now() < appointmentTime) {
        return res.status(400).json({ message: 'Cannot serve before scheduled time' });
    }
    const staff = await User.findById(req.user.id).select('assignedDeskNumber');
    const updates: Record<string, any> = { status: 'SERVING' };
    if (staff?.assignedDeskNumber) {
        updates.assignedDeskNumber = staff.assignedDeskNumber;
    }
    const updated = await Appointment.findByIdAndUpdate(req.params.id, updates, { new:true });
    if (updated?.serviceId) {
        sendQueueUpdate(String(updated.serviceId));
    }

    await logAudit({
        userId: req.user.id,
        userRole: req.user.role,
        action: 'APPOINTMENT_SERVE',
        resource: 'Appointment',
        resourceId: updated?._id,
        details: { deskNumber: staff?.assignedDeskNumber },
        ip: req.ip,
        userAgent: req.headers['user-agent']
    });

    res.json(updated);
};

export const requeueAppointment = async (req: AuthRequest, res: Response) => {
    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });
    if (!['WAITING', 'SERVING'].includes(appointment.status)) {
        return res.status(400).json({ message: 'Appointment cannot be requeued' });
    }
    appointment.status = 'WAITING';
    appointment.assignedDeskNumber = undefined;
    await appointment.save();
    sendQueueUpdate(String(appointment.serviceId));
    res.json(appointment);
};

export const completeAppointment = async (req: AuthRequest, res: Response) => {
    const appointment = await Appointment.findById(req.params.id)
        .populate('userId', 'firstName fatherName phone walletBalance')
        .populate('serviceId', 'name');
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });

    // Check if this is an offline service override (appointment was auto-refunded)
    const isOverride = appointment.paymentStatus === 'RELEASED' &&
        (appointment.status === 'MISSED_TIMEOUT' || appointment.status === 'MISSED_EXPIRED');

    if (isOverride) {
        // Service was delivered offline but money was refunded
        const heldAmount = appointment.heldAmount || 0;

        // Mark as completed and charged
        appointment.status = 'COMPLETED';
        appointment.paymentStatus = 'CHARGED';
        await appointment.save();

        // Create a debt transaction (customer owes money)
        await WalletTransaction.create({
            userId: appointment.userId._id,
            appointmentId: appointment._id,
            type: 'CHARGE',
            reason: 'OFFLINE_SERVICE_DEBT',
            amount: -heldAmount, // Negative = customer owes
            description: 'Service delivered offline - payment required'
        });

        // Notify customer
        sendToUser(String(appointment.userId._id), 'offline-service-payment-required', {
            appointmentId: appointment._id,
            serviceName: (appointment.serviceId as any)?.name,
            date: appointment.appointmentDate,
            amount: heldAmount,
            message: 'You received service. Payment was initially refunded due to system delay. Amount will be collected from your next wallet transaction.'
        });

        await logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'APPOINTMENT_COMPLETE',
            resource: 'Appointment',
            resourceId: appointment._id,
            details: {
                override: true,
                reason: 'Service delivered offline',
                amount: heldAmount,
                previousStatus: appointment.status
            },
            ip: req.ip,
            userAgent: req.headers['user-agent']
        });

        return res.json({
            ...appointment.toObject(),
            override: true,
            message: 'Service confirmed. Customer will be charged on next transaction.'
        });
    }

    // Normal completion flow
    await releaseSlotIfNeeded(appointment);
    await releaseHoldIfNeeded(appointment);

    appointment.status = 'COMPLETED';
    await appointment.save();
    sendQueueUpdate(String(appointment.serviceId));

    await logAudit({
        userId: req.user.id,
        userRole: req.user.role,
        action: 'APPOINTMENT_COMPLETE',
        resource: 'Appointment',
        resourceId: appointment._id,
        ip: req.ip,
        userAgent: req.headers['user-agent']
    });

    res.json(appointment);
};

export const missAppointment = async (req: AuthRequest, res: Response) => {
    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });

    await releaseSlotIfNeeded(appointment);
    if (appointment.paymentStatus === 'HELD' && appointment.heldAmount && appointment.heldAmount > 0) {
        await createPenaltyRequest(appointment, appointment.heldAmount, 'NO_SHOW');
    }

    appointment.status = 'MISSED';
    await appointment.save();
    sendQueueUpdate(String(appointment.serviceId));

    await logAudit({
        userId: req.user.id,
        userRole: req.user.role,
        action: 'APPOINTMENT_MISS',
        resource: 'Appointment',
        resourceId: appointment._id,
        details: { penaltyAmount: appointment.heldAmount },
        ip: req.ip,
        userAgent: req.headers['user-agent']
    });

    res.json(appointment);
};

export const releaseAppointment = async (req: AuthRequest, res: Response) => {
    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });

    await releaseSlotIfNeeded(appointment);
    await releaseHoldIfNeeded(appointment);

    appointment.status = 'CANCELLED';
    await appointment.save();
    sendQueueUpdate(String(appointment.serviceId));

    res.json(appointment);
};

export const cancelAppointment = async (req: AuthRequest, res: Response) => {
    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });
    if (appointment.userId.toString() !== req.user.id) {
        return res.status(403).json({ message: 'Forbidden' });
    }
    if (!['WAITING', 'SERVING'].includes(appointment.status)) {
        return res.status(400).json({ message: 'Appointment cannot be cancelled' });
    }

    await releaseSlotIfNeeded(appointment);
    const appointmentTime = new Date(appointment.appointmentDate).getTime();
    const nowTime = Date.now();
    const hoursUntil = (appointmentTime - nowTime) / (1000 * 60 * 60);
    const isLastMinute = Number.isFinite(hoursUntil) && hoursUntil <= LAST_MINUTE_CANCEL_WINDOW_HOURS;
    const fee = isLastMinute ? LAST_MINUTE_CANCEL_FEE : 0;
    await releaseHoldWithFee(appointment, fee);
    if (appointment.paymentStatus === 'HELD') {
        appointment.paymentStatus = fee > 0 ? 'HELD' : 'RELEASED';
    }
    appointment.status = 'CANCELLED';
    await appointment.save();
    sendQueueUpdate(String(appointment.serviceId));

    await logAudit({
        userId: req.user.id,
        userRole: req.user.role,
        action: 'APPOINTMENT_CANCEL',
        resource: 'Appointment',
        resourceId: appointment._id,
        details: { isLastMinute, feeCharged: fee },
        ip: req.ip,
        userAgent: req.headers['user-agent']
    });

    res.json({ appointment, feeCharged: fee });
};
