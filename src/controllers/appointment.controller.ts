import {Request, Response} from 'express';
import Appointment from '../models/Appointment.js';
import Service from '../models/Service.js';
import User from '../models/User.js';
import WalletTransaction from '../models/WalletTransaction.js';
import Payment from '../models/Payment.js';
import AppointmentSlot from '../models/AppointmentSlot.js';
import mongoose from 'mongoose';
import {
    DEFAULT_PAGE_LIMIT,
    NO_SHOW_FEE,
    PROVIDER_NO_SHOW_WINDOW_MINUTES
} from '../config/env.js';
import {sendToUser} from '../utils/eventBus.js';
import {sendQueueUpdate} from '../utils/publicQueueBus.js';
import {logAudit, getClientIp} from '../utils/audit.js';
import {refundPayment} from '../services/chapa.service.js';
import {getUserAgent, logAuditAction, validateServiceAvailability, validateAppointmentId} from '../utils/controllerHelpers.js';
import {queueService} from '../services/queue.service.js';
import {FinancialService} from '../services/financial.service.js';
import {invalidateProviderCaches} from '../utils/providerQueries.js';
import {cacheService} from '../services/cache.service.js';
import {normalizeEthiopianPhone} from '../utils/phoneUtils.js';
import {formatEthiopianDateForSMS, formatEthiopianTimeForSMS} from '../utils/ethiopianDate.js';
import {sendTelegramMessage} from '../services/telegram.service.js';

interface AuthRequest extends Request { user?: any }

const UNCOMPLETED_STATUSES = ['SCHEDULED', 'WAITING', 'SERVING'];

const loadProviderScope = async (userId: string) => {
    const user = await User.findById(userId).select('assignedServiceId assignedServiceIds').lean();
    if (!user) {
        return null;
    }
    const serviceIds = Array.isArray(user.assignedServiceIds) && user.assignedServiceIds.length > 0
        ? user.assignedServiceIds
        : (user.assignedServiceId ? [user.assignedServiceId] : []);
    if (serviceIds.length === 0) {
        return null;
    }
    return {
        serviceIds
    };
};

/**
 * Load provider scope and apply it to a query object
 * Returns error response if scope is not found
 */
const applyProviderScopeToQuery = async (
    userId: string,
    query: any
): Promise<{ success: boolean; errorResponse?: { status: number; json: any } }> => {
    const scope = await loadProviderScope(userId);
    if (!scope) {
        return {
            success: false,
            errorResponse: {
                status: 403,
                json: { message: 'Provider assignment required' }
            }
        };
    }

    // Filter by assigned services only - services already have location info
    query.serviceId = { $in: scope.serviceIds };

    return { success: true };
};

/**
 * Validate appointment ID and staff access in one step
 * Used by staff-only endpoints that require both checks
 */
const validateStaffAppointmentAccess = async (
    paramId: any,
    staffUserId: string
): Promise<{ valid: boolean; appointmentId?: string; errorResponse?: { status: number; json: any } }> => {
    const idValidation = validateAppointmentId(paramId);
    if (!idValidation.valid) {
        return idValidation;
    }

    const appointmentId = idValidation.appointmentId!;
    const hasAccess = await queueService.validateStaffAccess(staffUserId, appointmentId);
    if (!hasAccess) {
        return {
            valid: false,
            errorResponse: {
                status: 403,
                json: { message: 'You do not have access to this appointment' }
            }
        };
    }

    return { valid: true, appointmentId };
};

/**
 * Validate appointment ID and fetch appointment from database
 * Returns the appointment if valid, or an error response
 */
const validateAndFetchAppointment = async (
    paramId: any
): Promise<{ valid: boolean; appointment?: any; errorResponse?: { status: number; json: any } }> => {
    const idValidation = validateAppointmentId(paramId);
    if (!idValidation.valid) {
        return idValidation;
    }

    const appointmentId = idValidation.appointmentId!;
    const appointment = await Appointment.findById(appointmentId);
    if (!appointment) {
        return {
            valid: false,
            errorResponse: {
                status: 404,
                json: { message: 'Appointment not found' }
            }
        };
    }

    return { valid: true, appointment };
};

export const createAppointment = async (_req: AuthRequest, res: Response) => {
    return res.status(410).json({
        error: 'ENDPOINT_DEPRECATED',
        message: 'This endpoint is deprecated. Please use POST /payments/initialize-payment to book appointments.',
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
            const services = await Service.find({ providerUserId: req.user.id, deletedAt: null }).select('_id').lean();
            const serviceIds = services.map(s => s._id);
            if (serviceIds.length === 0) {
                return res.json({ items: [], total: 0, page: 1, limit: normalizedLimit });
            }
            query.serviceId = { $in: serviceIds };
        } else {
            const scopeResult = await applyProviderScopeToQuery(req.user.id, query);
            if (!scopeResult.success) {
                return res.status(scopeResult.errorResponse!.status)
                    .json(scopeResult.errorResponse!.json);
            }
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

        // Convert string IDs to ObjectIds for aggregation
        const aggregationQuery = { ...query };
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

        if (page || limit) {
            const [items, total] = await Promise.all([
                Appointment.aggregate([
                    { $match: aggregationQuery },
                    { $sort: { appointmentDate: -1 } },
                    { $skip: (normalizedPage - 1) * normalizedLimit },
                    { $limit: normalizedLimit },
                    {
                        $lookup: {
                            from: 'services',
                            localField: 'serviceId',
                            foreignField: '_id',
                            as: 'serviceData'
                        }
                    },
                    {
                        $lookup: {
                            from: 'users',
                            localField: 'userId',
                            foreignField: '_id',
                            as: 'userData'
                        }
                    },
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
                                        bookingFee: { $arrayElemAt: ['$serviceData.bookingFee', 0] },
                                        slotInterval: { $arrayElemAt: ['$serviceData.slotInterval', 0] },
                                        category: { $arrayElemAt: ['$serviceData.category', 0] }
                                    },
                                    else: null
                                }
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
                                        profilePicture: { $arrayElemAt: ['$userData.profilePicture', 0] }
                                    },
                                    else: null
                                }
                            }
                        }
                    },
                    { $project: { serviceData: 0, userData: 0 } }
                ]),
                Appointment.countDocuments(query)
            ]);
            return res.json({
                items,
                total,
                page: normalizedPage,
                limit: normalizedLimit
            });
        }

        const list = await Appointment.aggregate([
            { $match: aggregationQuery },
            { $sort: { appointmentDate: -1 } },
            {
                $lookup: {
                    from: 'services',
                    localField: 'serviceId',
                    foreignField: '_id',
                    as: 'serviceData'
                }
            },
            {
                $lookup: {
                    from: 'users',
                    localField: 'userId',
                    foreignField: '_id',
                    as: 'userData'
                }
            },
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
                                bookingFee: { $arrayElemAt: ['$serviceData.bookingFee', 0] },
                                slotInterval: { $arrayElemAt: ['$serviceData.slotInterval', 0] },
                                category: { $arrayElemAt: ['$serviceData.category', 0] }
                            },
                            else: null
                        }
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
                                profilePicture: { $arrayElemAt: ['$userData.profilePicture', 0] }
                            },
                            else: null
                        }
                    }
                }
            },
            { $project: { serviceData: 0, userData: 0 } }
        ]);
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
            const startOfDay = `${dateStr}T00:00:00.000Z`;
            const endOfDay = `${dateStr}T23:59:59.999Z`;
            matchStage.appointmentDate = { $gte: startOfDay, $lt: endOfDay };
        }

        // If not admin/staff, only show own appointments
        if (req.user.role === 'CUSTOMER') {
            matchStage.userId = req.user.id;
        } else if (req.user.role === 'PROVIDER') {
            // Check cache first
            const cacheKey = `provider:services:${req.user.id}`;
            let serviceIds = await cacheService.get(cacheKey);

            if (!serviceIds) {
                // Cache miss - query database
                const services = await Service.find({ providerUserId: req.user.id, deletedAt: null }).select('_id').lean();
                serviceIds = services.map(s => s._id);
                // Cache for 5 minutes (services rarely change)
                await cacheService.set(cacheKey, serviceIds, 300);
            }

            if (serviceIds.length === 0) {
                return res.json([]);
            }
            matchStage.serviceId = { $in: serviceIds };
        } else {
            // Staff or Admin - check cache first
            const cacheKey = `staff:services:${req.user.id}`;
            let serviceIds = await cacheService.get(cacheKey);

            if (!serviceIds) {
                // Cache miss - load scope
                const scopeResult = await applyProviderScopeToQuery(req.user.id, matchStage);
                if (!scopeResult.success) {
                    return res.status(scopeResult.errorResponse!.status)
                        .json(scopeResult.errorResponse!.json);
                }
                // Extract service IDs from the applied query
                serviceIds = matchStage.serviceId?.$in || [];
                // Cache for 5 minutes
                if (serviceIds.length > 0) {
                    await cacheService.set(cacheKey, serviceIds, 300);
                }
            } else {
                // Use cached service IDs
                matchStage.serviceId = { $in: serviceIds };
            }
        }

        // Use aggregation pipeline for better performance (single DB query instead of 3)
        const list = await Appointment.aggregate([
            { $match: matchStage },
            {
                $lookup: {
                    from: 'services',
                    localField: 'serviceId',
                    foreignField: '_id',
                    as: 'serviceData'
                }
            },
            {
                $lookup: {
                    from: 'users',
                    localField: 'userId',
                    foreignField: '_id',
                    as: 'userData'
                }
            },
            {
                $project: {
                    userId: 1,
                    serviceId: 1,
                    appointmentDate: 1,
                    appointmentTime: 1,
                    queueNumber: 1,
                    status: 1,
                    bookingType: 1,
                    bookingFee: 1,
                    bookingFeeStatus: 1,
                    paymentMethod: 1,
                    assignedDeskNumber: 1,
                    smartSmsSent: 1,
                    estimatedTravelMinutes: 1,
                    createdAt: 1,
                    // Flatten service data
                    'serviceId.name': { $arrayElemAt: ['$serviceData.name', 0] },
                    'serviceId.providerName': { $arrayElemAt: ['$serviceData.providerName', 0] },
                    'serviceId.subCity': { $arrayElemAt: ['$serviceData.subCity', 0] },
                    'serviceId.woreda': { $arrayElemAt: ['$serviceData.woreda', 0] },
                    'serviceId.bookingFee': { $arrayElemAt: ['$serviceData.bookingFee', 0] },
                    'serviceId.slotInterval': { $arrayElemAt: ['$serviceData.slotInterval', 0] },
                    'serviceId.category': { $arrayElemAt: ['$serviceData.category', 0] },
                    'serviceId._id': { $arrayElemAt: ['$serviceData._id', 0] },
                    // Flatten user data
                    'userId.firstName': { $arrayElemAt: ['$userData.firstName', 0] },
                    'userId.fatherName': { $arrayElemAt: ['$userData.fatherName', 0] },
                    'userId.grandfatherName': { $arrayElemAt: ['$userData.grandfatherName', 0] },
                    'userId.phone': { $arrayElemAt: ['$userData.phone', 0] },
                    'userId.profilePicture': { $arrayElemAt: ['$userData.profilePicture', 0] },
                    'userId._id': { $arrayElemAt: ['$userData._id', 0] }
                }
            },
            {
                $addFields: {
                    serviceId: {
                        _id: '$serviceId._id',
                        name: '$serviceId.name',
                        providerName: '$serviceId.providerName',
                        subCity: '$serviceId.subCity',
                        woreda: '$serviceId.woreda',
                        bookingFee: '$serviceId.bookingFee',
                        slotInterval: '$serviceId.slotInterval',
                        category: '$serviceId.category'
                    },
                    userId: {
                        _id: '$userId._id',
                        firstName: '$userId.firstName',
                        fatherName: '$userId.fatherName',
                        grandfatherName: '$userId.grandfatherName',
                        phone: '$userId.phone',
                        profilePicture: '$userId.profilePicture'
                    }
                }
            }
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
            const scope = await loadProviderScope(req.user.id);
            if (!scope) {
                return res.status(403).json({ message: 'Provider assignment required' });
            }
            const allowed = scope.serviceIds.some(id => String(id) == String(serviceId));
            if (!allowed) {
                return res.status(403).json({ message: 'Forbidden' });
            }
        }

        const now = new Date();
        const [appointments, reservedPayments] = await Promise.all([
            Appointment.find({
                serviceId,
                status: { $in: UNCOMPLETED_STATUSES }
            }).select('appointmentDate').lean(),
            Payment.find({
                'appointmentData.serviceId': serviceId,
                $or: [
                    { status: 'PENDING', reservedUntil: { $gt: now } },
                    { status: 'PROCESSING' }  // actively being confirmed — slot is taken
                ]
            }).select('appointmentData.appointmentDate').lean()
        ]);

        const reserved = reservedPayments.map(p => ({
            appointmentDate: p.appointmentData.appointmentDate,
            _reserved: true
        }));

        const result = [...appointments, ...reserved];
        res.json(result);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const serveAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status)
                .json(validation.errorResponse!.json);
        }
        const appointmentId = validation.appointmentId!;

        // Get staff desk number
        const staff = await User.findById(req.user.id).select('assignedDeskNumber').lean();

        // Use service layer for business logic
        const updated = await queueService.serveAppointment(
            appointmentId,
             req.user.id,
             staff?.assignedDeskNumber
         );

        // Run service lookup and audit log in parallel — they're independent
        const [service] = await Promise.all([
            Service.findById(updated.serviceId).select('providerUserId').lean(),
            logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_SERVE', 'Appointment', updated._id, { deskNumber: staff?.assignedDeskNumber })
        ]);
        if (service) {
            invalidateProviderCaches(String(service.providerUserId)); // fire-and-forget
        }

        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const requeueAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status)
                .json(validation.errorResponse!.json);
        }
        const appointmentId = validation.appointmentId!;

        // Use service layer for business logic
        const updated = await queueService.requeueAppointment(appointmentId);

        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const completeAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status)
                .json(validation.errorResponse!.json);
        }
        const appointmentId = validation.appointmentId!;
        const updated = await queueService.completeAppointment(appointmentId);

        // Run service lookup and audit log in parallel — they're independent
        const [service] = await Promise.all([
            Service.findById(updated.serviceId).select('providerUserId').lean(),
            logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_COMPLETE', 'Appointment', updated._id)
        ]);
        if (service) {
            invalidateProviderCaches(String(service.providerUserId)); // fire-and-forget
        }

        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const missAppointment = async (req: AuthRequest, res: Response) => {
    try {
        const validation = await validateStaffAppointmentAccess(req.params.id, req.user.id);
        if (!validation.valid) {
            return res.status(validation.errorResponse!.status)
                .json(validation.errorResponse!.json);
        }
        const appointmentId = validation.appointmentId!;

        // Use service layer for business logic (includes transaction, debt, notifications)
        const updated = await queueService.missAppointment(appointmentId);

        // Run service lookup and audit log in parallel — they're independent
        const [service] = await Promise.all([
            Service.findById(updated.serviceId).select('providerUserId').lean(),
            logAuditAction(req, req.user.id, req.user.role, 'APPOINTMENT_MISS', 'Appointment', updated._id, { debtAdded: NO_SHOW_FEE })
        ]);
        if (service) {
            invalidateProviderCaches(String(service.providerUserId)); // fire-and-forget
        }

        res.json(updated);
    } catch (error: any) {
        res.status(400).json({ message: error.message });
    }
};

export const releaseAppointment = async (req: AuthRequest, res: Response) => {
    const validation = await validateAndFetchAppointment(req.params.id);
    if (!validation.valid) {
        return res.status(validation.errorResponse!.status)
            .json(validation.errorResponse!.json);
    }
    const appointment = validation.appointment!;

    // Staff can only release/cancel staff-assisted bookings (walk-in, free)
    // Paid online bookings must be cancelled by the customer for proper refund handling
    const isStaffAssistedBooking = appointment.paymentMethod === 'WALK_IN_ASSISTED' && appointment.bookingFee === 0;

    if (!isStaffAssistedBooking) {
        return res.status(403).json({
            message: 'Cannot release paid online bookings. Customer must cancel for proper refund processing.'
        });
    }

    // Staff can release staff-assisted bookings at any time (no time restriction)
    // These are free walk-in bookings, so no refund issues

    // Staff release - no penalty added
    appointment.status = 'CANCELLED';
    appointment.cancelledByRole = 'STAFF';
    appointment.cancelledAt = new Date();
    appointment.cancellationReason = (req.body && req.body.reason) || 'Released by staff without penalty';
    await appointment.save();

    // Release the slot so it can be rebooked
    await AppointmentSlot.findOneAndUpdate(
        { serviceId: appointment.serviceId, appointmentDate: appointment.appointmentDate, bookedCount: { $gt: 0 } },
        { $inc: { bookedCount: -1 } }
    );

    // Invalidate provider caches after release
    const service = await Service.findById(appointment.serviceId).select('providerUserId').lean();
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
    const validation = await validateAndFetchAppointment(req.params.id);
    if (!validation.valid) {
        return res.status(validation.errorResponse!.status)
            .json(validation.errorResponse!.json);
    }
    const appointment = validation.appointment!;

    if (appointment.userId.toString() !== req.user.id) {
        return res.status(403).json({ message: 'Forbidden' });
    }
    if (!['WAITING', 'SERVING', 'SCHEDULED'].includes(appointment.status)) {
        return res.status(400).json({ message: 'Appointment cannot be cancelled' });
    }

    const appointmentTime = new Date(appointment.appointmentDate).getTime();
    const nowTime = Date.now();
    const hoursUntil = (appointmentTime - nowTime) / (1000 * 60 * 60);

    // Check if this is a staff-assisted FREE booking (walk-in)
    const isStaffAssistedFree = appointment.paymentMethod === 'WALK_IN_ASSISTED' && appointment.bookingFee === 0;

    type PendingRefund = { payment: any; amount: number; reason: string; description: string };
    let pendingRefund: PendingRefund | null = null;

    // Block manual cancellation for the first 30 min after appointment time.
    // After that window the background job fires automatically; if it hasn't yet, we handle it here.
    if (!isStaffAssistedFree && hoursUntil < 0) {
        const minutesPast = Math.abs(hoursUntil) * 60;

        if (minutesPast < PROVIDER_NO_SHOW_WINDOW_MINUTES) {
            const lockoutEndsAt = new Date(appointmentTime + PROVIDER_NO_SHOW_WINDOW_MINUTES * 60 * 1000);
            return res.status(400).json({
                message:
                    `Cancellation is locked for ${PROVIDER_NO_SHOW_WINDOW_MINUTES} minutes after your appointment time. ` +
                    `If your service provider does not attend to you by ${lockoutEndsAt.toLocaleTimeString('en-ET', { timeZone: 'Africa/Addis_Ababa', hour: '2-digit', minute: '2-digit' })}, ` +
                    `your booking fee will be automatically refunded in full.`,
                lockoutEndsAt: lockoutEndsAt.toISOString(),
                autoRefundAt: lockoutEndsAt.toISOString()
            });
        }

        // > 30 min past and job hasn't fired yet — cancel with no customer penalty.
        appointment.penaltyType = 'PROVIDER_NO_SHOW';
        const latePayment = await Payment.findOne({ appointmentId: appointment._id, status: 'COMPLETED' });
        if (latePayment && latePayment.bookingFee > 0) {
            pendingRefund = {
                payment: latePayment,
                amount: latePayment.bookingFee,
                reason: 'PROVIDER_NO_SHOW_REFUND',
                description: `Full refund ${latePayment.bookingFee}br — provider no-show (${Math.round(minutesPast)}min past)`
            };
        }
    } else if (isStaffAssistedFree) {
        // FREE walk-in — no penalty, no refund needed

    } else {
        // Determine same-day vs future-day in East Africa Time (UTC+3)
        const EAT_OFFSET = 3 * 60 * 60 * 1000;
        const todayEATString = new Date(Date.now() + EAT_OFFSET).toISOString().split('T')[0];
        const apptDayString = typeof appointment.appointmentDate === 'string'
            ? appointment.appointmentDate.split('T')[0]
            : new Date(appointment.appointmentDate).toISOString().split('T')[0];
        const isAppointmentToday = todayEATString === apptDayString;

        if (isAppointmentToday) {
            // SAME DAY: booking fee kept as cancellation cost — no refund, no extra debt
        } else {
            // FUTURE DAY: full refund — queue for Phase 3
            const payment = await Payment.findOne({ appointmentId: appointment._id, status: 'COMPLETED' });
            if (payment && payment.bookingFee > 0) {
                pendingRefund = {
                    payment,
                    amount: payment.bookingFee,
                    reason: 'EARLY_CANCEL_REFUND',
                    description: 'Full refund — cancelled before appointment day'
                };
            } else {
                console.error(`[Cancellation] No payment record for appointment ${appointment._id} — flagged for admin review`);
                await logAudit({
                    userId: req.user.id, userRole: req.user.role, action: 'APPOINTMENT_CANCEL',
                    resource: 'Appointment', resourceId: appointment._id,
                    details: { warning: 'No payment record found for full refund', tier: 'FULL_REFUND' },
                    status: 'FAILED'
                });
            }
        }
    }

    // Persist cancellation first — if the Chapa refund below fails, the appointment is
    // already durably cancelled and the refund can be retried separately.
    appointment.status = 'CANCELLED';
    appointment.cancelledByRole = 'CUSTOMER';
    appointment.cancelledAt = new Date();
    await appointment.save();

    const dateString = typeof appointment.appointmentDate === 'string'
        ? appointment.appointmentDate.split('T')[0]
        : (appointment.appointmentDate as Date).toISOString().split('T')[0];

    // Release the slot so it can be booked again
    await AppointmentSlot.findOneAndUpdate(
        { serviceId: appointment.serviceId, appointmentDate: appointment.appointmentDate, bookedCount: { $gt: 0 } },
        { $inc: { bookedCount: -1 } }
    );

    await Promise.all([
        cacheService.resetCapacity(appointment.serviceId.toString(), dateString),
        cacheService.invalidateAvailability(appointment.serviceId.toString(), dateString)
    ]);

    const service = await Service.findById(appointment.serviceId).select('providerUserId name');
    if (service) {
        await invalidateProviderCaches(String(service.providerUserId));
    }

    sendQueueUpdate(String(appointment.serviceId));

    if (pendingRefund) {
        const { payment: refundPaymentDoc, amount: refundAmt, reason: refundReason, description: refundDesc } = pendingRefund;
        try {
            const refundResponse = await refundPayment(
                refundPaymentDoc.chapaReference,
                refundAmt,
                refundDesc
            );
            refundPaymentDoc.status = 'REFUNDED';
            refundPaymentDoc.refundedAt = new Date();
            refundPaymentDoc.refundReference = refundResponse.data?.refund_id || refundResponse.data?.tx_ref;
            await refundPaymentDoc.save();

            await WalletTransaction.create({
                userId: req.user.id,
                appointmentId: appointment._id,
                type: 'REFUND',
                reason: refundReason,
                amount: refundAmt,
                chapaReference: refundPaymentDoc.chapaReference,
                description: refundDesc
            });

            sendToUser(String(req.user.id), 'refund-processed', {
                appointmentId: appointment._id,
                amount: refundAmt,
                message: `Your refund of ${refundAmt}br has been processed.`
            });

        } catch (error: any) {
            console.error('[Cancellation] Chapa refund failed:', error.message);
            await WalletTransaction.create({
                userId: req.user.id,
                appointmentId: appointment._id,
                type: 'REFUND',
                reason: refundReason,
                amount: refundAmt,
                description: `Refund pending — Chapa error: ${error.message}`
            });
            sendToUser(String(req.user.id), 'refund-pending', {
                appointmentId: appointment._id,
                amount: refundAmt,
                message: 'Your refund is being processed. It may take 3–5 business days.'
            });
        }
    }

    let cancellationTier: 'FREE_WALK_IN' | 'NO_REFUND' | 'FULL_REFUND' | 'PROVIDER_NO_SHOW';
    let feeCharged = 0;
    let refundAmount = 0;

    if (isStaffAssistedFree) {
        cancellationTier = 'FREE_WALK_IN';
    } else if (hoursUntil < 0) {
        cancellationTier = 'PROVIDER_NO_SHOW';
        refundAmount = appointment.bookingFee || 0;
    } else {
        const EAT_OFFSET = 3 * 60 * 60 * 1000;
        const todayEATString = new Date(Date.now() + EAT_OFFSET).toISOString().split('T')[0];
        const apptDayString = typeof appointment.appointmentDate === 'string'
            ? appointment.appointmentDate.split('T')[0]
            : new Date(appointment.appointmentDate).toISOString().split('T')[0];
        if (todayEATString === apptDayString) {
            cancellationTier = 'NO_REFUND';
            feeCharged = appointment.bookingFee || 0;
        } else {
            cancellationTier = 'FULL_REFUND';
            refundAmount = appointment.bookingFee || 0;
        }
    }

    await logAuditAction(
        req,
        req.user.id,
        req.user.role,
        'APPOINTMENT_CANCEL',
        'Appointment',
        appointment._id,
        {
            cancellationTier,
            hoursUntil: hoursUntil || 0,
            feeCharged,
            refundAmount,
            isStaffAssistedFree
        }
    );

    res.json({
        appointment,
        cancellationTier,
        hoursUntilAppointment: hoursUntil || 0,
        feeCharged,
        refundAmount,
        message:
            cancellationTier === 'FREE_WALK_IN' ? 'Walk-in booking cancelled — no penalty' :
            cancellationTier === 'PROVIDER_NO_SHOW' ? `Cancelled — provider did not show up. Full refund of ${refundAmount}br is being processed.` :
            cancellationTier === 'NO_REFUND' ? `Same-day cancellation: your ${feeCharged}br booking fee is non-refundable.` :
            `Full refund: ${refundAmount}br returned`
    });

    // Fire-and-forget Telegram cancellation notification
    void (async () => {
        try {
            const tgUser = await User.findById(req.user.id).select('telegramChatId preferredLanguage').lean() as any;
            if (!tgUser?.telegramChatId) return;

            const lang: 'am' | 'en' = tgUser.preferredLanguage || 'am';
            const svcName = (service as any)?.name || '';

            const msgs: Record<typeof cancellationTier, { am: string; en: string }> = {
                FREE_WALK_IN: {
                    am: `❌ <b>ቀጠሮ ተሰርዟል</b>\n\n📋 አገልግሎት: ${svcName}\n💬 ምንም ክፍያ አልተቀጣም።`,
                    en: `❌ <b>Booking Cancelled</b>\n\n📋 Service: ${svcName}\n💬 No fee charged.`,
                },
                NO_REFUND: {
                    am: `❌ <b>ቀጠሮ ተሰርዟል</b>\n\n📋 አገልግሎት: ${svcName}\n💳 ${feeCharged}ብር — ዛሬ ስለሰረዙ ተመላሽ አይደረግም።`,
                    en: `❌ <b>Booking Cancelled</b>\n\n📋 Service: ${svcName}\n💳 ${feeCharged} ETB — non-refundable (same-day cancellation).`,
                },
                FULL_REFUND: {
                    am: `❌ <b>ቀጠሮ ተሰርዟል</b>\n\n📋 አገልግሎት: ${svcName}\n✅ ${refundAmount}ብር ሙሉ ተመላሽ እየተካሄደ ነው።`,
                    en: `❌ <b>Booking Cancelled</b>\n\n📋 Service: ${svcName}\n✅ Full refund of ${refundAmount} ETB is being processed.`,
                },
                PROVIDER_NO_SHOW: {
                    am: `❌ <b>ቀጠሮ ተሰርዟል — አቅራቢው አልቀረበም</b>\n\n📋 አገልግሎት: ${svcName}\n✅ ${refundAmount}ብር ሙሉ ተመላሽ እየተካሄደ ነው።`,
                    en: `❌ <b>Booking Cancelled — Provider No-Show</b>\n\n📋 Service: ${svcName}\n✅ Full refund of ${refundAmount} ETB is being processed.`,
                },
            };

            await sendTelegramMessage(tgUser.telegramChatId, msgs[cancellationTier][lang], 'HTML');
        } catch (tgErr: any) {
            console.error('[Cancellation TG] Notification error:', tgErr.message);
        }
    })();
};

/**
 * Staff-Assisted Booking
 * For Woreda reception staff to book appointments on behalf of citizens without smartphones
 * POST /api/appointments/staff-assisted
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
            forceBook
        } = req.body;

        const appointmentDate = String(rawAppointmentDate || '');
        if (!citizenPhone || !serviceId || !appointmentDate || !appointmentTime) {
            return res.status(400).json({
                error: 'Missing required fields: citizenPhone, serviceId, appointmentDate, appointmentTime'
            });
        }

        const normalizedPhone = normalizeEthiopianPhone(citizenPhone);
        if (!/^0[97]\d{8}$/.test(normalizedPhone)) {
            return res.status(400).json({
                error: 'Invalid phone number',
                message: 'Phone number must be 10 digits starting with 09 or 07'
            });
        }

        if (!req.user || !['STAFF', 'ADMIN', 'PROVIDER'].includes(req.user.role)) {
            return res.status(403).json({ error: 'Only staff can use this endpoint' });
        }

        const service = await Service.findById(serviceId).lean();
        const serviceValidation = validateServiceAvailability(service, 'error');
        if (!serviceValidation.valid) {
            return res.status(serviceValidation.errorResponse!.status)
                .json(serviceValidation.errorResponse!.json);
        }

        const validService = service!;
        let parsedDate: Date;
        try {
            parsedDate = new Date(appointmentDate);
            if (isNaN(parsedDate.getTime())) {
                throw new Error('Invalid date');
            }
        } catch (e) {
            return res.status(400).json({
                error: 'Invalid date format',
                received: appointmentDate,
                expected: 'YYYY-MM-DD or valid date string'
            });
        }

        const year = parsedDate.getFullYear();
        const month = String(parsedDate.getMonth() + 1).padStart(2, '0');
        const day = String(parsedDate.getDate()).padStart(2, '0');
        const dateOnly = `${year}-${month}-${day}`;

        const ethiopianDateTimeString = `${dateOnly}T${appointmentTime}:00.000+03:00`;
        const appointmentDateTime = new Date(ethiopianDateTimeString);
        if (isNaN(appointmentDateTime.getTime())) {
            return res.status(400).json({
                error: 'Invalid time format',
                received: { appointmentDate, appointmentTime },
                dateOnly,
                constructed: ethiopianDateTimeString
            });
        }

        const now = new Date();
        if (appointmentDateTime < now) {
            return res.status(400).json({ error: 'Cannot book appointments in the past' });
        }

        let citizen = await User.findOne({ phone: normalizedPhone });

        if (!citizen) {
            try {
                citizen = await User.create({
                    firstName: citizenFirstName || 'Citizen',
                    fatherName: citizenFatherName || '',
                    phone: normalizedPhone,
                    role: 'CUSTOMER',
                    phoneVerified: true,
                    isAssistedUser: true
                });
            } catch (createError: any) {
                if (createError.code === 11000 || createError.message?.includes('duplicate key')) {
                    const existingUser = await User.findOne({ phone: normalizedPhone });
                    if (!existingUser) {
                        return res.status(500).json({
                            error: 'Failed to create or retrieve user',
                            message: 'Phone number registration failed. Please try again.'
                        });
                    }

                    if (existingUser.role !== 'CUSTOMER') {
                        return res.status(400).json({
                            error: 'Phone number already registered',
                            message: `This phone number is already registered as ${existingUser.role}. Staff/admin cannot book appointments for themselves. Please use a different phone number.`,
                            registeredRole: existingUser.role
                        });
                    }

                    citizen = existingUser;
                } else {
                    throw createError;
                }
            }
        } else {
            if (citizen.role !== 'CUSTOMER') {
                return res.status(400).json({
                    error: 'Phone number already registered',
                    message: `This phone number is already registered as ${citizen.role}. Staff/admin cannot book appointments for themselves. Please use a different phone number.`,
                    registeredRole: citizen.role
                });
            }
        }

        const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
        const recentNoShows = await Appointment.countDocuments({
            userId: citizen._id,
            paymentMethod: 'WALK_IN_ASSISTED',
            status: { $in: ['MISSED', 'MISSED_TIMEOUT', 'MISSED_EXPIRED'] },
            createdAt: { $gte: ninetyDaysAgo }
        });

        if (recentNoShows >= 3 && !forceBook) {
            console.log(`[Staff-Assisted] WARNING: Citizen ${normalizedPhone} has ${recentNoShows} no-shows in past 90 days`);

            return res.status(400).json({
                error: 'NO_SHOW_WARNING',
                message: `⚠️ WARNING: This citizen has ${recentNoShows} no-shows in the past 3 months. Please verify they will attend before booking.`,
                noShowCount: recentNoShows,
                citizenName: `${citizen.firstName} ${citizen.fatherName}`,
                citizenPhone: citizen.phone,
                canOverride: true,
                hint: 'To proceed anyway, add "forceBook": true to your request'
            });
        }

        if (recentNoShows >= 3 && forceBook) {
            console.log(`[Staff-Assisted] Force booking despite ${recentNoShows} no-shows for ${normalizedPhone} (staff override)`);
        }

        const existingServiceAppointment = await Appointment.findOne({
            userId: citizen._id,
            serviceId: validService._id,
            status: { $in: ['SCHEDULED', 'WAITING', 'SERVING'] }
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
                    status: existingServiceAppointment.status
                }
            });
        }

        const datePart = appointmentDate.split('T')[0];
        const startOfDay = `${datePart}T00:00:00.000Z`;
        const endOfDay = `${datePart}T23:59:59.999Z`;

        const existingAppointment = await Appointment.findOne({
            userId: citizen._id,
            appointmentDate: { $gte: startOfDay, $lt: endOfDay },
            status: { $in: ['SCHEDULED', 'WAITING', 'SERVING'] }
        }).lean();

        if (existingAppointment) {
            return res.status(400).json({
                error: 'Citizen already has an appointment on this date',
                existing: {
                    date: existingAppointment.appointmentDate,
                    time: existingAppointment.appointmentTime,
                    service: existingAppointment.serviceId
                }
            });
        }

        // Assign queue number atomically — prevents duplicate numbers under concurrent staff bookings
        const dayStart = new Date(appointmentDateTime);
        dayStart.setHours(0, 0, 0, 0);
        const slotDoc = await AppointmentSlot.findOneAndUpdate(
            { serviceId: validService._id, appointmentDate: dayStart.toISOString() },
            { $inc: { lastQueueNumber: 1 } },
            { upsert: true, new: true }
        );
        const queueNumber = slotDoc.lastQueueNumber;

        // Check if provider has on-site booking enabled
        const provider = await User.findById(validService.providerUserId);
        const chargeOnSiteBookingFee = provider?.onSiteBookingEnabled === true;

        const appointment = await Appointment.create({
            userId: citizen._id,
            serviceId: validService._id,
            appointmentDate: appointmentDateTime.toISOString(),
            appointmentTime,
            queueNumber,
            status: 'SCHEDULED',
            bookingType: 'APPOINTMENT',
            bookingFee: 0,
            bookingFeeStatus: 'NONE',
            paymentMethod: 'WALK_IN_ASSISTED',
            assistedByStaff: req.user.id,
            providerName: validService.providerName,
            subCity: validService.subCity,
            woreda: validService.woreda,
            slotInterval: validService.slotInterval || 30,
            estimatedTravelMinutes: 15,
            onSiteBookingFeeCharged: chargeOnSiteBookingFee
        });

        // Collect on-site booking add-on fee from provider (admin-enabled: +1 ETB per walk-in)
        if (chargeOnSiteBookingFee && validService.providerUserId) {
            await User.findByIdAndUpdate(validService.providerUserId, {
                $inc: { providerDebt: 1 }
            });
            await WalletTransaction.create({
                userId: validService.providerUserId,
                appointmentId: appointment._id,
                type: 'DEBT',
                reason: 'ON_SITE_BOOKING_FEE',
                amount: 1,
                debtAmount: 1,
                description: 'On-site booking add-on fee (+1br) — deducted from next payout'
            });
        }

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
                staffNotes: notes
            },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        await invalidateProviderCaches(validService._id.toString());

        res.json({
            success: true,
            appointment: {
                id: appointment._id,
                appointmentDate,
                appointmentTime,
                service: validService.name,
                citizen: {
                    name: `${citizen.firstName} ${citizen.fatherName}`,
                    phone: normalizedPhone
                },
                status: appointment.status,
                bookingReference: appointment._id.toString().slice(-8).toUpperCase()
            },
            message: 'Appointment booked successfully. Please provide written confirmation to citizen (Queue #' + String(queueNumber).padStart(3, '0') + ').'
        });

    } catch (error: any) {
        console.error('[Staff-Assisted Booking] Error:', error);
        res.status(500).json({
            error: 'Failed to create appointment',
            message: error.message || 'Unknown error',
            details: process.env.NODE_ENV === 'development' ? error.stack : undefined
        });
    }
};


