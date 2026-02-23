import { Request, Response } from 'express';
import User from '../models/User.js';
import Service from '../models/Service.js';
import ProviderSubscription from '../models/ProviderSubscription.js';
import Appointment from '../models/Appointment.js';
import WalletTransaction from '../models/WalletTransaction.js';
import { PROVIDER_SUBSCRIPTION_FLAT, PROVIDER_TRIAL_DAYS, PROVIDER_TRIAL_SERVICES } from '../config/env.js';
import { Request as ExpressRequest } from 'express';
import SecurityEvent from '../models/SecurityEvent.js';
import { sendToUser } from '../utils/eventBus.js';
import { invalidateProviderStatus } from '../utils/providerStatusCache.js';
import { sendSMS } from '../services/sms.service.js';
import { normalizeEthiopianPhone } from '../utils/phoneUtils.js';
import { cacheService } from '../services/cache.service.js';

interface AuthRequest extends ExpressRequest {
    user?: any;
}

export const getMe = async (req: AuthRequest, res: Response) => {
    try {
        const user = await User.findById(req.user?.id)
            .select('firstName fatherName grandfatherName role assignedServiceId assignedServiceIds assignedSubCity assignedWoreda assignedDeskNumber staffRoleTitle profilePicture phone email fin phoneVerified')
            .populate('assignedServiceId', 'name subCity woreda publicSlug')
            .populate('assignedServiceIds', 'name subCity woreda publicSlug');
        if (!user) return res.status(404).json({ message: 'User not found' });
        res.json(user);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const updateMyProfile = async (req: AuthRequest, res: Response) => {
    try {
        const { firstName, fatherName, grandfatherName, email } = req.body;

        const updateData: any = {};
        if (firstName) updateData.firstName = firstName;
        if (fatherName) updateData.fatherName = fatherName;
        if (grandfatherName) updateData.grandfatherName = grandfatherName;
        if (email) updateData.email = email;
        // Note: profilePicture is set at registration only and cannot be updated by users

        const user = await User.findByIdAndUpdate(
            req.user?.id,
            updateData,
            { new: true }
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
            { new: true }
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
        const service = await Service.findById(id);
        if (!service) return res.status(404).json({ message: 'Service not found' });
        service.status = 'ACTIVE';
        await service.save();

        // Activate provider user account when their first service is approved
        let provider = null;
        if (service.providerUserId) {
            provider = await User.findById(service.providerUserId);
            if (provider && provider.isActive === false) {
                provider.isActive = true;
                await provider.save();
            }
        }

        // Handle subscription based on tier
        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

        let subscription = await ProviderSubscription.findOne({
            providerId: service.providerUserId,
            period: currentPeriod
        });

        if (subscription) {
            // Subscription exists from registration
            if (subscription.tier === 'STARTER') {
                // Activate the STARTER tier immediately with 30-day trial
                subscription.status = 'ACTIVE';
                subscription.paidAt = now;
                const expiresAt = new Date(now);
                expiresAt.setDate(expiresAt.getDate() + 30);
                subscription.expiresAt = expiresAt;
                await subscription.save();

                // Send SMS: Approved - you can login
                if (provider) {
                    await sendSMS(provider.phone, `✅ Approved! Your STARTER account is active. Login at teraye.com`);
                }
            } else if (subscription.tier === 'ENTERPRISE') {
                // ENTERPRISE - keep PENDING, admin needs to set custom pricing via /subscriptions/admin/change-tier
                // Provider can login but subscription shows PENDING until admin sets pricing
                if (provider) {
                    await sendSMS(provider.phone, `✅ Approved! Our team will contact you to finalize ENTERPRISE pricing. Login at teraye.com`);
                }
            } else {
                // PROFESSIONAL - keep subscription PENDING, but allow login
                // Provider will see payment requirement in dashboard and can pay via Chapa
                if (provider) {
                    await sendSMS(provider.phone, `✅ Approved! Login at teraye.com to activate your ${subscription.tier} plan`);
                }
            }
        } else {
            // Legacy flow: Create FREE subscription for old registrations without tier
            const trialEnd = new Date(now.getTime() + PROVIDER_TRIAL_DAYS * 24 * 60 * 60 * 1000);
            const trialStartPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
            const trialEndPeriod = `${trialEnd.getUTCFullYear()}-${String(trialEnd.getUTCMonth() + 1).padStart(2, '0')}`;
            const periods = trialStartPeriod === trialEndPeriod ? [trialStartPeriod] : [trialStartPeriod, trialEndPeriod];

            for (const period of periods) {
                const existing = await ProviderSubscription.findOne({ providerId: service.providerUserId, period });
                if (existing) continue;

                const currentTrials = await ProviderSubscription.countDocuments({
                    period,
                    providerId: service.providerUserId
                });
                const eligibleForTrial = currentTrials < PROVIDER_TRIAL_SERVICES;

                if (eligibleForTrial) {
                    await ProviderSubscription.create({
                        providerId: service.providerUserId,
                        period,
                        tier: 'STARTER',
                        amount: 0,
                        status: 'ACTIVE',
                        paidAt: new Date()
                    });
                } else {
                    await ProviderSubscription.create({
                        providerId: service.providerUserId,
                        period,
                        tier: 'STARTER',
                        amount: PROVIDER_SUBSCRIPTION_FLAT,
                        status: 'PENDING'
                    });
                }
            }
        }

        // Invalidate provider cache after updating subscriptions
        if (service.providerUserId) {
            invalidateProviderStatus(String(service.providerUserId));
        }

        res.json(service);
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

                // Notify provider about rejection
                sendToUser(String(provider._id), 'service-declined', {
                    serviceName: service.name,
                    reason: reason
                });
            }

            // Invalidate provider cache
            invalidateProviderStatus(String(service.providerUserId));
        }

        res.json({
            message: 'Service declined successfully',
            service
        });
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

        const query: any = {};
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
                .select('firstName fatherName phone role businessName licenseNumber isActive isFrozen frozenReason createdAt deletedAt twoFactorEnabled')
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
        const user = await User.findByIdAndUpdate(
            id,
            { isActive: false, deactivatedAt: new Date(), deactivatedBy: req.user.id },
            { new: true }
        ).select('firstName role isActive');
        if (!user) return res.status(404).json({ message: 'User not found' });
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
            { new: true }
        ).select('firstName role isActive');
        if (!user) return res.status(404).json({ message: 'User not found' });
        res.json(user);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const deleteUser = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const user = await User.findById(id).select('role').lean();
        if (!user) return res.status(404).json({ message: 'User not found' });
        if (user.role === 'ADMIN') {
            return res.status(400).json({ message: 'Cannot delete admin account' });
        }

        // For PROVIDER: comprehensive deletion with refunds
        if (user.role === 'PROVIDER') {
            // Step 1: Get all services for this provider
            const services = await Service.find({ providerUserId: id, deletedAt: null });
            const serviceIds = services.map(s => s._id);

            if (services.length > 0) {
                // Step 2: Check for future appointments
                const now = new Date();
                const today = now.toISOString().split('T')[0]; // Format: YYYY-MM-DD
                const futureAppointments = await Appointment.find({
                    serviceId: { $in: serviceIds },
                    appointmentDate: { $gte: today },
                    status: { $in: ['WAITING', 'SERVING'] }
                }).populate('userId', 'walletDebt').lean();

                // Step 3: Freeze all services (prevent new bookings)
                await Service.updateMany(
                    { _id: { $in: serviceIds } },
                    { status: 'DECLINED' } // Use DECLINED to prevent bookings
                );

                // Step 4: Freeze provider account
                user.isFrozen = true;
                user.frozenAt = new Date();
                user.frozenReason = 'Provider account deleted - services frozen and customers refunded';
                await user.save();

                // Step 5: Process refunds for all affected customers (optimized batch processing)
                const refundSummary = [];
                const appointmentUpdates: any[] = [];
                const userUpdates = new Map<string, number>(); // userId -> debtReduction
                const walletTransactions: any[] = [];
                const notifications: any[] = [];

                // First pass: Prepare all updates
                for (const appt of futureAppointments) {
                    const userId = String(appt.userId._id);
                    const bookingFee = appt.bookingFee || 0;
                    const userWalletDebt = (appt.userId as any).walletDebt || 0;

                    // Prepare appointment cancellation
                    appointmentUpdates.push({
                        updateOne: {
                            filter: { _id: appt._id },
                            update: { $set: { status: 'CANCELLED', cancelledByRole: 'ADMIN', cancelledAt: new Date() } }
                        }
                    });

                    if (bookingFee > 0 && userWalletDebt > 0) {
                        const debtReduction = Math.min(userWalletDebt, bookingFee);

                        // Aggregate debt reductions by user
                        userUpdates.set(userId, (userUpdates.get(userId) || 0) + debtReduction);

                        // Prepare wallet transaction
                        walletTransactions.push({
                            userId,
                            appointmentId: appt._id,
                            type: 'DEBT_PAYMENT',
                            reason: 'PROVIDER_DELETED_REFUND',
                            amount: debtReduction,
                            debtAmount: -debtReduction
                        });

                        refundSummary.push({
                            customerId: userId,
                            appointmentId: appt._id,
                            refundAmount: bookingFee
                        });
                    }

                    // Prepare notification
                    notifications.push({
                        userId,
                        appointmentId: appt._id,
                        queueNumber: appt.queueNumber,
                        refundAmount: bookingFee
                    });
                }

                // Second pass: Execute all updates in parallel batches
                const batchOperations = [];

                // Batch 1: Update all appointments
                if (appointmentUpdates.length > 0) {
                    batchOperations.push(Appointment.bulkWrite(appointmentUpdates));
                }

                // Batch 2: Update all user wallet debts
                if (userUpdates.size > 0) {
                    const userBulkOps = Array.from(userUpdates.entries()).map(([userId, debtReduction]) => ({
                        updateOne: {
                            filter: { _id: userId },
                            update: { $inc: { walletDebt: -debtReduction } }
                        }
                    }));
                    batchOperations.push(User.bulkWrite(userBulkOps));
                }

                // Batch 3: Create all wallet transactions
                if (walletTransactions.length > 0) {
                    batchOperations.push(WalletTransaction.insertMany(walletTransactions));
                }

                // Execute all batches in parallel
                await Promise.all(batchOperations);

                // Send notifications (non-blocking)
                notifications.forEach(notif => {
                    sendToUser(notif.userId, 'appointment-cancelled-refund', {
                        appointmentId: notif.appointmentId,
                        queueNumber: notif.queueNumber,
                        refundAmount: notif.refundAmount,
                        reason: 'Service provider no longer available'
                    });
                });

                // Step 6: Soft delete provider (keep for audit trail)
                await User.findByIdAndUpdate(
                    id,
                    { isActive: false, deletedAt: new Date(), deletedBy: req.user.id }
                );

                // Notify provider
                sendToUser(String(id), 'account-deleted', {
                    reason: 'Your account has been deleted by admin',
                    refundedAppointments: refundSummary.length
                });

                // Invalidate provider service cache
                await cacheService.del(`provider:services:${id}`);

                res.json({
                    success: true,
                    message: 'Provider deleted, services frozen, and customers refunded',
                    refundedAppointments: refundSummary.length,
                    frozenServices: services.length
                });
            } else {
                // No services - hard delete provider
                await User.findByIdAndDelete(id);

                // Invalidate provider service cache
                await cacheService.del(`provider:services:${id}`);

                res.json({ success: true, message: 'Provider deleted (no services found)' });
            }
        } else if (user.role === 'STAFF') {
            // For staff: soft delete and invalidate cache
            await User.findByIdAndUpdate(
                id,
                { isActive: false, deletedAt: new Date(), deletedBy: req.user.id }
            );

            // Invalidate staff service cache
            await cacheService.del(`staff:services:${id}`);

            res.json({ success: true });
        } else {
            // For non-providers/non-staff: soft delete
            await User.findByIdAndUpdate(
                id,
                { isActive: false, deletedAt: new Date(), deletedBy: req.user.id }
            );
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

export const remindProviderInvoices = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const provider = await User.findById(id).select('role');
        if (!provider) return res.status(404).json({ message: 'User not found' });
        if (provider.role !== 'PROVIDER') {
            return res.status(400).json({ message: 'Only providers can be reminded' });
        }
        const services = await Service.find({ providerUserId: id, deletedAt: null }).select('_id');
        const serviceIds = services.map(service => service._id);
        const overdueThreshold = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
        const pendingInvoices = await ProviderSubscription.find({
            serviceId: { $in: serviceIds },
            status: 'PENDING',
            createdAt: { $lte: overdueThreshold }
        }).select('_id period amount');
        sendToUser(String(id), 'subscription-invoice-reminder', {
            count: pendingInvoices.length,
            invoices: pendingInvoices
        });
        res.json({ count: pendingInvoices.length });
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

export const checkPhoneExists = async (req: Request, res: Response) => {
    try {
        const { phone } = req.query;

        if (!phone || typeof phone !== 'string') {
            return res.status(400).json({ message: 'Phone number is required' });
        }

        const normalizedPhone = normalizeEthiopianPhone(phone);
        const user = await User.findOne({
            phone: normalizedPhone,
            role: 'CUSTOMER'
        }).select('firstName fatherName isAssistedUser password');

        if (user) {
            return res.json({
                exists: true,
                user: {
                    firstName: user.firstName,
                    fatherName: user.fatherName,
                    isOnlineUser: !!user.password
                }
            });
        }

        return res.json({ exists: false });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};
