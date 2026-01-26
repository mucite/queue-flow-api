import { Request, Response } from 'express';
import ProviderSubscription from '../models/ProviderSubscription';
import Service from '../models/Service';
import { PROVIDER_SUBSCRIPTION_FLAT, PROVIDER_TRIAL_SERVICES } from '../config/env';
import { sendToUser } from '../utils/eventBus';
import { invalidateProviderStatus } from '../utils/providerStatusCache';

const parsePeriod = (period: string) => {
    const [yearStr, monthStr] = period.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    if (!year || !month || month < 1 || month > 12) return null;
    return { year, month };
};

export const createSubscriptionInvoice = async (req: Request, res: Response) => {
    try {
        const { serviceId, period, amount } = req.body;
        if (!serviceId || !period) {
            return res.status(400).json({ message: 'serviceId and period are required' });
        }
        const parsed = parsePeriod(period);
        if (!parsed) return res.status(400).json({ message: 'Invalid period' });
        const service = await Service.findById(serviceId);
        if (!service) return res.status(404).json({ message: 'Service not found' });

        const deskCount = service.deskCount || 1;
        const normalizedAmount = Number(amount) || PROVIDER_SUBSCRIPTION_FLAT;
        if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) {
            return res.status(400).json({ message: 'Amount must be greater than 0' });
        }

        const invoice = await ProviderSubscription.create({
            serviceId,
            period,
            amount: normalizedAmount,
            status: 'PENDING'
        });

        await invoice.populate('serviceId');
        if (service.providerUserId) {
            sendToUser(String(service.providerUserId), 'subscription-invoice-created', { id: invoice._id, period: invoice.period });
        }
        res.status(201).json(invoice);
    } catch (error: any) {
        if (error?.code === 11000) {
            return res.status(400).json({ message: 'Invoice already exists for this service and period' });
        }
        res.status(500).json({ message: error.message });
    }
};

export const listSubscriptions = async (req: Request, res: Response) => {
    try {
        const { period, status } = req.query;
        const query: any = {};
        if (period) query.period = period;
        if (status) query.status = status;
        const list = await ProviderSubscription.find(query).sort({ createdAt: -1 }).populate('serviceId');
        res.json(list);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const markSubscriptionPaid = async (req: Request, res: Response) => {
    try {
        const { txId } = req.body;
        const subscription = await ProviderSubscription.findById(req.params.id);
        if (!subscription) return res.status(404).json({ message: 'Subscription not found' });
        if (subscription.status === 'PAID') {
            return res.status(400).json({ message: 'Subscription already paid' });
        }
        subscription.declineReason = undefined;
        subscription.declinedAt = undefined;
        subscription.declinedBy = undefined;
        subscription.status = 'PAID';
        if (txId) {
            subscription.txId = txId;
        }
        subscription.paidBy = (req as any).user?.id;
        subscription.paidAt = new Date();
        await subscription.save();
        await subscription.populate('serviceId');

        // Invalidate provider status cache after payment
        const service = await Service.findById(subscription.serviceId).select('providerUserId');
        if (service?.providerUserId) {
            invalidateProviderStatus(String(service.providerUserId));
        }

        res.json(subscription);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const declineSubscriptionInvoice = async (req: Request, res: Response) => {
    try {
        const { reason } = req.body;
        const subscription = await ProviderSubscription.findById(req.params.id);
        if (!subscription) return res.status(404).json({ message: 'Subscription not found' });
        if (subscription.status === 'PAID') {
            return res.status(400).json({ message: 'Cannot decline a paid invoice' });
        }
        subscription.status = 'DECLINED';
        subscription.declineReason = typeof reason === 'string' ? reason.trim() : 'Transaction mismatch';
        subscription.declinedAt = new Date();
        subscription.declinedBy = (req as any).user?.id;
        await subscription.save();
        await subscription.populate('serviceId');
        const service = await Service.findById(subscription.serviceId).select('providerUserId');
        if (service?.providerUserId) {
            // Invalidate provider status cache after decline
            invalidateProviderStatus(String(service.providerUserId));
            sendToUser(String(service.providerUserId), 'subscription-invoice-declined', {
                id: subscription._id,
                reason: subscription.declineReason
            });
        }
        res.json(subscription);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const submitSubscriptionPayment = async (req: Request, res: Response) => {
    try {
        const { txId, method } = req.body;
        if (!txId || typeof txId !== 'string') {
            return res.status(400).json({ message: 'txId is required' });
        }
        const subscription = await ProviderSubscription.findById(req.params.id);
        if (!subscription) return res.status(404).json({ message: 'Subscription not found' });
        if (subscription.status === 'PAID') {
            return res.status(400).json({ message: 'Subscription already paid' });
        }
        const service = await Service.findById(subscription.serviceId).select('providerUserId');
        if (!service) return res.status(404).json({ message: 'Service not found' });
        if (String(service.providerUserId) !== String((req as any).user?.id)) {
            return res.status(403).json({ message: 'Forbidden' });
        }

        subscription.txId = txId;
        subscription.paymentMethod = method === 'BANK' || method === 'CASH' ? method : 'TELEBIRR';
        subscription.paymentSubmittedAt = new Date();
        subscription.status = 'PENDING';
        subscription.declineReason = undefined;
        subscription.declinedAt = undefined;
        subscription.declinedBy = undefined;
        await subscription.save();
        await subscription.populate('serviceId');

        // Invalidate provider status cache after payment submission
        if (service.providerUserId) {
            invalidateProviderStatus(String(service.providerUserId));
        }

        res.json(subscription);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const createFreeTrial = async (req: Request, res: Response) => {
    try {
        const { serviceId, startPeriod } = req.body;
        if (!serviceId) return res.status(400).json({ message: 'serviceId is required' });
        const service = await Service.findById(serviceId);
        if (!service) return res.status(404).json({ message: 'Service not found' });
        if (service.deletedAt) return res.status(400).json({ message: 'Service is no longer available' });

        const now = new Date();
        const period = startPeriod || `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        const parsed = parsePeriod(period);
        if (!parsed) return res.status(400).json({ message: 'Invalid period' });

        const existing = await ProviderSubscription.findOne({ serviceId, period });
        if (existing) {
            return res.status(400).json({ message: 'Subscription already exists for this period' });
        }

        const providerServices = await Service.find({ providerUserId: service.providerUserId, deletedAt: null }).select('_id');
        const providerServiceIds = providerServices.map(s => s._id);
        const currentTrials = await ProviderSubscription.countDocuments({
            period,
            freeTrial: true,
            serviceId: { $in: providerServiceIds }
        });
        if (currentTrials >= PROVIDER_TRIAL_SERVICES) {
            return res.status(400).json({ message: 'Free trial limit reached for this period' });
        }

        const trial = await ProviderSubscription.create({
            serviceId,
            period,
            amount: 0,
            status: 'PAID',
            freeTrial: true,
            paidAt: new Date()
        });

        res.status(201).json(trial);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const generateMonthlyInvoices = async (req: Request, res: Response) => {
    try {
        const { period } = req.body;
        if (!period || typeof period !== 'string') {
            return res.status(400).json({ message: 'period is required (YYYY-MM)' });
        }
        const parsed = parsePeriod(period);
        if (!parsed) return res.status(400).json({ message: 'Invalid period' });
        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        if (period !== currentPeriod) {
            return res.status(400).json({ message: 'Only the current month can be generated' });
        }

        const services = await Service.find({ status: 'ACTIVE', deletedAt: null }).select('_id deskCount providerUserId');
        const serviceIds = services.map(service => String(service._id));
        const existing = await ProviderSubscription.find({ period, serviceId: { $in: serviceIds } }).select('serviceId');
        const existingIds = new Set(existing.map(item => String(item.serviceId)));

        const created: any[] = [];
        for (const service of services) {
            if (existingIds.has(String(service._id))) continue;
            const amount = PROVIDER_SUBSCRIPTION_FLAT;
            if (!Number.isFinite(amount) || amount <= 0) continue;
            const invoice = await ProviderSubscription.create({
                serviceId: service._id,
                period,
                amount,
                status: 'PENDING'
            });
            created.push(invoice);
            if (service.providerUserId) {
                sendToUser(String(service.providerUserId), 'subscription-invoice-created', { id: invoice._id, period });
            }
        }

        res.status(201).json({ period, createdCount: created.length });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};
