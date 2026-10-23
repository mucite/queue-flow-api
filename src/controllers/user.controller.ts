import { Request, Response } from 'express';
import User from '../models/User.js';
import Service from '../models/Service.js';
import Appointment from '../models/Appointment.js';
import { Request as ExpressRequest } from 'express';
import SecurityEvent from '../models/SecurityEvent.js';
import { sendToUser } from '../utils/eventBus.js';
import { invalidateProviderStatus } from '../utils/providerStatusCache.js';
import { notifyProviderDecision, recordDecision } from '../services/providerNotification.service.js';
import { normalizeEthiopianPhone } from '../utils/phoneUtils.js';
import { cacheService } from '../services/cache.service.js';
import { logAudit, getClientIp } from '../utils/audit.js';
import { softDeleteUpdate } from '../utils/softDelete.js';
import { visitHistoryForStaff } from './appointment.controller.js';
interface AuthRequest extends ExpressRequest {
    user?: any;
}

export const getMe = async (req: AuthRequest, res: Response) => {
    try {
        const user = await User.findById(req.user?.id)
            .select('firstName fatherName grandfatherName role assignedServiceId assignedServiceIds assignedSubCity assignedWoreda assignedDeskNumber staffRoleTitle profilePicture phone email fin phoneVerified')
            .populate('assignedServiceId', 'name subCity woreda publicSlug')
            .populate('assignedServiceIds', 'name subCity woreda publicSlug category deskCount deskLabels');
        if (!user) return res.status(404).json({ message: 'User not found' });
        if (user.role !== 'STAFF') return res.json(user);

        // A clinic has one waiting-room TV, so the board link staff copy
        // covers every room of their clinic, not only the ones they work in
        const assigned: any[] = (user.assignedServiceIds as any[])?.length ? (user.assignedServiceIds as any[]) : [user.assignedServiceId].filter(Boolean);
        const first = assigned[0] ? await Service.findById(assigned[0]._id ?? assigned[0]).select('providerUserId').lean() : null;
        const clinicServices = first?.providerUserId
            ? await Service.find({ providerUserId: first.providerUserId, status: 'ACTIVE', deletedAt: null, publicSlug: { $nin: [null, ''] } })
                .select('name publicSlug').sort({ createdAt: 1 }).lean()
            : [];
        res.json({ ...user.toObject(), clinicServices });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const updateMyProfile = async (req: AuthRequest, res: Response) => {
    try {
        const { firstName, fatherName, grandfatherName, email, preferredLanguage } = req.body;

        const updateData: any = {};
        if (firstName) updateData.firstName = firstName;
        if (fatherName) updateData.fatherName = fatherName;
        if (grandfatherName) updateData.grandfatherName = grandfatherName;
        if (email) updateData.email = email;
        if (preferredLanguage && ['am', 'en'].includes(preferredLanguage)) updateData.preferredLanguage = preferredLanguage;
        // Note: profilePicture is set at registration only and cannot be updated by users

        const user = await User.findByIdAndUpdate(
            req.user?.id,
            updateData,
            { returnDocument: 'after' }
        ).select('firstName fatherName grandfatherName email profilePicture phone fin');

        if (!user) return res.status(404).json({ message: 'User not found' });
        res.json(user);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const assignProvider = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { serviceId, serviceIds, subCity, woreda } = req.body;
        const requestedServiceIds = Array.isArray(serviceIds)
            ? serviceIds
            : (serviceId ? [serviceId] : []);

        if (requestedServiceIds.length === 0) {
            return res.status(400).json({ message: 'Service assignment is required' });
        }

        const services = await Service.find({ _id: { $in: requestedServiceIds }, deletedAt: null }).lean();
        if (services.length !== requestedServiceIds.length) {
            return res.status(404).json({ message: 'Service not found' });
        }

        const primaryService = services[0];
        if ((subCity && subCity !== primaryService.subCity) || (woreda && woreda !== primaryService.woreda)) {
            return res.status(400).json({ message: 'Assigned location does not match service' });
        }

        const user = await User.findByIdAndUpdate(
            id,
            {
                assignedServiceId: primaryService._id,
                assignedServiceIds: services.map(service => service._id),
                assignedSubCity: primaryService.subCity,
                assignedWoreda: primaryService.woreda
            },
            { returnDocument: 'after' }
        ).select('firstName role assignedServiceId assignedServiceIds assignedSubCity assignedWoreda');

        if (!user) return res.status(404).json({ message: 'User not found' });

        // Invalidate staff service cache (for /today endpoint performance)
        await cacheService.del(`staff:services:${id}`);

        res.json(user);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const listProviderRequests = async (req: Request, res: Response) => {
    try {
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const skip = (page - 1) * limit;

        const [services, total] = await Promise.all([
            Service.find({ status: 'PENDING', deletedAt: null })
                .skip(skip)
                .limit(limit)
                .populate('providerUserId', 'firstName fatherName phone businessName licenseNumber address buildingName')
                .lean(),
            Service.countDocuments({ status: 'PENDING', deletedAt: null })
        ]);

        res.json({ items: services, total, page, limit });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const approveProviderService = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        const service = await Service.findByIdAndUpdate(
            id,
            { status: 'ACTIVE' },
            { new: true }
        );
        if (!service) return res.status(404).json({ message: 'Service not found' });

        // The decision is stamped before the response so a crash between here and
        // the send leaves a row the retry job can pick up.
        if (service.providerUserId) {
            await recordDecision(service._id as any, 'APPROVED');
        }

        res.json(service);

        // Fire-and-forget: activate provider account + notify + invalidate cache
        if (service.providerUserId) {
            void (async () => {
                try {
                    await Promise.all([
                        User.updateOne({ _id: service.providerUserId, isActive: false }, { $set: { isActive: true } }),
                        invalidateProviderStatus(String(service.providerUserId))
                    ]);

                    await notifyProviderDecision({
                        serviceId: service._id as any,
                        providerUserId: service.providerUserId as any,
                        kind: 'APPROVED'
                    });
                } catch (err: any) {
                    console.error('[approveProviderService] Post-response error:', err.message);
                }
            })();
        }
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const declineProviderService = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { reason } = req.body;

        if (!reason || !String(reason).trim()) {
            return res.status(400).json({ message: 'Decline reason is required' });
        }

        const service = await Service.findById(id);
        if (!service) return res.status(404).json({ message: 'Service not found' });

        if (service.status !== 'PENDING') {
            return res.status(400).json({ message: 'Only pending services can be declined' });
        }

        // Mark service as declined
        service.status = 'DECLINED';
        await service.save();

        // Mark provider account with rejection reason
        if (service.providerUserId) {
            const provider = await User.findById(service.providerUserId);
            if (provider) {
                // Store rejection reason - will be shown at login
                provider.frozenReason = String(reason).trim();
                provider.isFrozen = true;
                provider.frozenAt = new Date();
                await provider.save();

                // SSE only reaches a connected client, and a declined provider is
                // frozen out of login — so it can never be the only channel here.
                sendToUser(String(provider._id), 'service-declined', {
                    serviceName: service.name,
                    reason: reason
                });
            }

            // Invalidate provider cache
            invalidateProviderStatus(String(service.providerUserId));

            await recordDecision(service._id as any, 'DECLINED', String(reason));
        }

        res.json({
            message: 'Service declined successfully',
            service
        });

        if (service.providerUserId) {
            void (async () => {
                try {
                    await notifyProviderDecision({
                        serviceId: service._id as any,
                        providerUserId: service.providerUserId as any,
                        kind: 'DECLINED',
                        reason: String(reason)
                    });
                } catch (err: any) {
                    console.error('[declineProviderService] Post-response error:', err.message);
                }
            })();
        }
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const listUsers = async (req: AuthRequest, res: Response) => {
    try {
        const { role, status, q } = req.query;
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const skip = (page - 1) * limit;

        // Deleted accounts are gone as far as admins are concerned; their rows
        // stay only for history (appointments, payments, audit).
        const query: any = { deletedAt: null };
        if (role && typeof role === 'string') {
            query.role = role.toUpperCase();
        }
        if (status === 'DEACTIVATED') {
            query.isActive = false;
        } else if (status === 'ACTIVE') {
            query.isActive = true;
        } else if (status === 'FROZEN') {
            query.isFrozen = true;
        }
        if (q && typeof q === 'string') {
            const term = q.trim();
            if (term) {
                query.$or = [
                    { firstName: new RegExp(term, 'i') },
                    { fatherName: new RegExp(term, 'i') },
                    { phone: new RegExp(term, 'i') },
                    { businessName: new RegExp(term, 'i') }
                ];
            }
        }

        const [users, total] = await Promise.all([
            User.find(query)
                .select('firstName fatherName phone role businessName licenseNumber isActive isFrozen frozenReason createdAt deletedAt')
                .skip(skip)
                .limit(limit)
                .lean(),
            User.countDocuments(query)
        ]);

        res.json({ items: users, total, page, limit });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const deactivateUser = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        // An admin deactivating themselves — or the only other admin — locks
        // everyone out of the dashboard with no way back in short of the DB.
        if (String(id) === String(req.user.id)) {
            return res.status(400).json({ message: 'You cannot deactivate your own account' });
        }
        const target = await User.findById(id).select('role').lean();
        if (!target) return res.status(404).json({ message: 'User not found' });
        if (target.role === 'ADMIN') {
            return res.status(400).json({ message: 'Cannot deactivate admin account' });
        }
        const user = await User.findByIdAndUpdate(
            id,
            { isActive: false, deactivatedAt: new Date(), deactivatedBy: req.user.id },
            { returnDocument: 'after' }
        ).select('firstName role isActive');
        if (!user) return res.status(404).json({ message: 'User not found' });
        cacheService.invalidateUserStatus(String(id)); // invalidate so next request re-checks DB
        res.json(user);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const activateUser = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const user = await User.findByIdAndUpdate(
            id,
            { isActive: true, deactivatedAt: null, deactivatedBy: null },
            { returnDocument: 'after' }
        ).select('firstName role isActive');
        if (!user) return res.status(404).json({ message: 'User not found' });
        cacheService.invalidateUserStatus(String(id)); // invalidate so next request gets fresh status
        res.json(user);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const deleteUser = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
        const user = await User.findById(id).select('role firstName fatherName phone licenseNumber telegramId deletedAt').lean();
        if (!user) return res.status(404).json({ message: 'User not found' });
        if (user.role === 'ADMIN') {
            return res.status(400).json({ message: 'Cannot delete admin account' });
        }
        if (user.deletedAt) {
            return res.status(409).json({ message: 'User is already deleted' });
        }

        // Every branch below ends the account; record who did it and why, and
        // drop the cached status so the auth middleware stops honouring the
        // user's token now rather than when the 60s cache expires.
        const finish = (details: Record<string, unknown>) => {
            cacheService.invalidateUserStatus(String(id));
            void logAudit({
                userId: req.user.id,
                userRole: req.user.role,
                action: 'USER_DELETE',
                resource: 'User',
                resourceId: String(id),
                details: { targetRole: user.role, name: `${user.firstName || ''} ${user.fatherName || ''}`.trim(), phone: user.phone, reason: reason || undefined, ...details },
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                force: true,
            });
        };

        if (user.role === 'PROVIDER') {
            const services = await Service.find({ providerUserId: id, deletedAt: null });
            const serviceIds = services.map(s => s._id);

            if (services.length > 0) {
                const today = new Date().toISOString().split('T')[0];
                const futureAppointments = await Appointment.find({
                    serviceId: { $in: serviceIds },
                    appointmentDate: { $gte: today },
                    status: { $in: ['WAITING', 'SERVING', 'SCHEDULED'] }
                }).select('_id userId queueNumber').lean();

                await Service.updateMany(
                    { _id: { $in: serviceIds } },
                    { status: 'DECLINED' }
                );

                await Appointment.updateMany(
                    { _id: { $in: futureAppointments.map(a => a._id) } },
                    { $set: { status: 'CANCELLED', cancelledByRole: 'ADMIN', cancelledAt: new Date() } }
                );

                futureAppointments.forEach(appt => {
                    sendToUser(String(appt.userId), 'appointment-cancelled', {
                        appointmentId: appt._id,
                        queueNumber: appt.queueNumber,
                        reason: 'Service provider no longer available',
                    });
                });

                await User.findByIdAndUpdate(
                    id,
                    softDeleteUpdate(user, req.user.id, { isFrozen: true, frozenAt: new Date(), frozenReason: 'Provider deleted' })
                );

                sendToUser(String(id), 'account-deleted', {
                    reason: 'Your account has been deleted by admin',
                    cancelledAppointments: futureAppointments.length,
                });

                await cacheService.del(`provider:services:${id}`);
                finish({ cancelledAppointments: futureAppointments.length, frozenServices: services.length });

                res.json({
                    success: true,
                    message: 'Provider deleted and services frozen',
                    cancelledAppointments: futureAppointments.length,
                    frozenServices: services.length,
                });
            } else {
                await User.findByIdAndDelete(id);
                await cacheService.del(`provider:services:${id}`);
                finish({ hardDeleted: true });
                res.json({ success: true, message: 'Provider deleted (no services found)' });
            }
        } else if (user.role === 'STAFF') {
            // For staff: soft delete and invalidate cache
            await User.findByIdAndUpdate(id, softDeleteUpdate(user, req.user.id));

            // Invalidate staff service cache
            await cacheService.del(`staff:services:${id}`);
            finish({});

            res.json({ success: true });
        } else {
            // For non-providers/non-staff: soft delete
            await User.findByIdAndUpdate(id, softDeleteUpdate(user, req.user.id));
            finish({});
            res.json({ success: true });
        }
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const freezeProvider = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const provider = await User.findById(id);
        if (!provider) return res.status(404).json({ message: 'User not found' });
        if (provider.role !== 'PROVIDER') {
            return res.status(400).json({ message: 'Only providers can be frozen' });
        }
        provider.isFrozen = true;
        provider.frozenAt = new Date();
        provider.frozenReason = 'Admin freeze: unpaid invoices';
        await provider.save();
        sendToUser(String(provider._id), 'provider-frozen', { reason: provider.frozenReason });
        res.json({ success: true });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const unfreezeProvider = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const provider = await User.findById(id);
        if (!provider) return res.status(404).json({ message: 'User not found' });
        if (provider.role !== 'PROVIDER') {
            return res.status(400).json({ message: 'Only providers can be unfrozen' });
        }
        provider.isFrozen = false;
        provider.frozenReason = undefined;
        provider.frozenAt = undefined;
        // Also reactivate if they were declined
        if (provider.isActive === false) {
            provider.isActive = true;
        }
        await provider.save();
        sendToUser(String(provider._id), 'provider-unfrozen', { reason: 'Admin unfreeze - account reactivated' });
        res.json({ success: true });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};


export const listSecurityEvents = async (req: AuthRequest, res: Response) => {
    try {
        const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
        const events = await SecurityEvent.find({})
            .sort({ createdAt: -1 })
            .limit(limit)
            .populate('userId', 'firstName fatherName phone role')
            .lean();
        res.json(events);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const checkPhoneExists = async (req: AuthRequest, res: Response) => {
    try {
        const { phone, serviceId } = req.query;

        if (!phone || typeof phone !== 'string') {
            return res.status(400).json({ message: 'Phone number is required' });
        }

        const normalizedPhone = normalizeEthiopianPhone(phone);
        const user = await User.findOne({
            phone: normalizedPhone,
            role: 'CUSTOMER'
        }).select('firstName fatherName');

        if (user) {
            const history = await visitHistoryForStaff(
                req.user.id, req.user.role, user._id, typeof serviceId === 'string' && serviceId ? serviceId : undefined
            );
            return res.json({
                exists: true,
                user: { firstName: user.firstName, fatherName: user.fatherName },
                cardNumber: history.cardNumber ?? null,
                patients: history.patients,
            });
        }

        return res.json({ exists: false });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};
