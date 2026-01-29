import { Request, Response } from 'express';
import User from '../models/User';
import Service from '../models/Service';
import ProviderSubscription from '../models/ProviderSubscription';
import { PROVIDER_SUBSCRIPTION_FLAT, PROVIDER_TRIAL_DAYS, PROVIDER_TRIAL_SERVICES } from '../config/env';
import { Request as ExpressRequest } from 'express';
import SecurityEvent from '../models/SecurityEvent';
import { sendToUser } from '../utils/eventBus';
import { invalidateProviderStatus } from '../utils/providerStatusCache';

interface AuthRequest extends ExpressRequest {
    user?: any;
}

export const getMe = async (req: AuthRequest, res: Response) => {
    try {
        const user = await User.findById(req.user?.id)
            .select('firstName fatherName grandfatherName role assignedServiceId assignedServiceIds assignedSubCity assignedWoreda assignedDeskNumber staffRoleTitle profilePicture phone email fin')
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

        const services = await Service.find({ _id: { $in: requestedServiceIds }, deletedAt: null });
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
        if (service.providerUserId) {
            const provider = await User.findById(service.providerUserId);
            if (provider && provider.isActive === false) {
                provider.isActive = true;
                await provider.save();
            }
        }

        const now = new Date();
        const trialEnd = new Date(now.getTime() + PROVIDER_TRIAL_DAYS * 24 * 60 * 60 * 1000);
        const trialStartPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        const trialEndPeriod = `${trialEnd.getUTCFullYear()}-${String(trialEnd.getUTCMonth() + 1).padStart(2, '0')}`;
        const periods = trialStartPeriod === trialEndPeriod ? [trialStartPeriod] : [trialStartPeriod, trialEndPeriod];
        const providerServices = await Service.find({ providerUserId: service.providerUserId, deletedAt: null }).select('_id');
        const providerServiceIds = providerServices.map(s => s._id);
        for (const period of periods) {
            const existing = await ProviderSubscription.findOne({ serviceId: service._id, period });
            if (existing) continue;

            const currentTrials = await ProviderSubscription.countDocuments({
                period,
                freeTrial: true,
                serviceId: { $in: providerServiceIds }
            });
            const eligibleForTrial = currentTrials < PROVIDER_TRIAL_SERVICES;

            if (eligibleForTrial) {
                await ProviderSubscription.create({
                    serviceId: service._id,
                    period,
                    amount: 0,
                    status: 'PAID',
                    freeTrial: true,
                    paidAt: new Date()
                });
            } else {
                await ProviderSubscription.create({
                    serviceId: service._id,
                    period,
                    amount: PROVIDER_SUBSCRIPTION_FLAT,
                    status: 'PENDING'
                });
            }
        }

        // Invalidate provider cache after creating subscriptions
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
        const user = await User.findById(id).select('role');
        if (!user) return res.status(404).json({ message: 'User not found' });
        if (user.role === 'ADMIN') {
            return res.status(400).json({ message: 'Cannot delete admin account' });
        }
        await User.findByIdAndUpdate(
            id,
            { isActive: false, deletedAt: new Date(), deletedBy: req.user.id }
        );
        res.json({ success: true });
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
        await provider.save();
        sendToUser(String(provider._id), 'provider-unfrozen', { reason: 'Admin unfreeze' });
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
            .populate('userId', 'firstName fatherName phone role');
        res.json(events);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};
