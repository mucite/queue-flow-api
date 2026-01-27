import { Request, Response } from 'express';
import ProviderSubscription from '../models/ProviderSubscription';
import SubscriptionPayment from '../models/SubscriptionPayment';
import Service from '../models/Service';
import { PROVIDER_SUBSCRIPTION_FLAT, PROVIDER_TRIAL_SERVICES } from '../config/env';
import { sendToUser } from '../utils/eventBus';
import { invalidateProviderStatus } from '../utils/providerStatusCache';
import { initializePayment, verifyPayment, generateTxRef, sanitizeChapaDescription } from '../services/chapa.service';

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

// Initialize Chapa payment for subscription invoice
export const initializeSubscriptionPayment = async (req: Request, res: Response) => {
    try {
        const { subscriptionId } = req.body;

        if (!subscriptionId) {
            return res.status(400).json({ message: 'subscriptionId is required' });
        }

        const subscription = await ProviderSubscription.findById(subscriptionId).populate('serviceId');
        if (!subscription) {
            return res.status(404).json({ message: 'Subscription invoice not found' });
        }

        if (subscription.status === 'PAID') {
            return res.status(400).json({ message: 'Invoice already paid' });
        }

        const service = subscription.serviceId as any;
        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }

        // Verify provider owns this service
        if (String(service.providerUserId) !== String((req as any).user?.id)) {
            return res.status(403).json({ message: 'Forbidden: You can only pay for your own services' });
        }

        const amount = subscription.amount;
        const txRef = generateTxRef();
        const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

        // Create subscription payment record
        const subscriptionPayment = await SubscriptionPayment.create({
            userId: (req as any).user.id,
            subscriptionId: subscription._id,
            serviceId: service._id,
            period: subscription.period,
            amount,
            chapaReference: txRef,
            status: 'PENDING',
            expiresAt
        });

        // Initialize Chapa payment
        const chapaResponse = await initializePayment({
            amount,
            email: (req as any).user.email || `provider_${(req as any).user.id}@queueflow.com`,
            firstName: (req as any).user.firstName || 'Provider',
            lastName: (req as any).user.fatherName || 'User',
            txRef,
            customization: {
                title: 'Subscription', // Max 16 chars for Chapa
                description: sanitizeChapaDescription(`${subscription.period} - ${service.name}`)
            }
        });

        if (chapaResponse.status !== 'success' || !chapaResponse.data?.checkout_url) {
            subscriptionPayment.status = 'FAILED';
            subscriptionPayment.failedAt = new Date();
            await subscriptionPayment.save();
            return res.status(500).json({ message: 'Failed to initialize payment with Chapa' });
        }

        res.json({
            paymentId: subscriptionPayment._id,
            subscriptionId: subscription._id,
            period: subscription.period,
            amount,
            chapaCheckoutUrl: chapaResponse.data.checkout_url,
            txRef,
            message: `Subscription payment for ${subscription.period}: ${amount}br`
        });
    } catch (error: any) {
        console.error('Initialize subscription payment error:', error);
        res.status(500).json({ message: error.message });
    }
};

// Check subscription payment status
export const checkSubscriptionPaymentStatus = async (req: Request, res: Response) => {
    try {
        const { paymentId } = req.params;

        const payment = await SubscriptionPayment.findById(paymentId);
        if (!payment) {
            return res.status(404).json({ message: 'Payment not found' });
        }

        // Verify user owns this payment
        if (String(payment.userId) !== String((req as any).user?.id)) {
            return res.status(403).json({ message: 'Forbidden' });
        }

        // If already completed, return status
        if (payment.status === 'COMPLETED') {
            const subscription = await ProviderSubscription.findById(payment.subscriptionId);
            return res.json({
                status: 'COMPLETED',
                subscriptionId: subscription?._id,
                period: payment.period,
                amount: payment.amount,
                completedAt: payment.completedAt
            });
        }

        // If pending, try to verify with Chapa
        if (payment.status === 'PENDING') {
            try {
                const verification = await verifyPayment(payment.chapaReference);

                if (verification.status === 'success') {
                    // Update payment status
                    payment.status = 'COMPLETED';
                    payment.chapaResponse = verification;
                    payment.completedAt = new Date();
                    await payment.save();

                    // Update subscription invoice
                    const subscription = await ProviderSubscription.findById(payment.subscriptionId);
                    if (subscription) {
                        subscription.status = 'PAID';
                        subscription.paymentId = payment._id;
                        subscription.txId = payment.chapaReference;  // Store Chapa reference for invoice display
                        subscription.paidAt = new Date();
                        await subscription.save();

                        // Invalidate provider status cache
                        const service = await Service.findById(subscription.serviceId).select('providerUserId');
                        if (service?.providerUserId) {
                            invalidateProviderStatus(String(service.providerUserId));

                            // Notify provider
                            sendToUser(String(service.providerUserId), 'subscription-paid', {
                                subscriptionId: subscription._id,
                                period: subscription.period,
                                amount: payment.amount
                            });
                        }

                        return res.json({
                            status: 'COMPLETED',
                            subscriptionId: subscription._id,
                            period: payment.period,
                            amount: payment.amount,
                            completedAt: payment.completedAt
                        });
                    }
                }
            } catch (verifyError) {
                console.error('Chapa verification error:', verifyError);
            }
        }

        // Return current status
        res.json({
            status: payment.status,
            period: payment.period,
            amount: payment.amount,
            expiresAt: payment.expiresAt
        });
    } catch (error: any) {
        console.error('Check subscription payment status error:', error);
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
