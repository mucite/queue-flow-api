import { Request, Response, NextFunction } from 'express';
import Service from '../models/Service';
import ProviderSubscription from '../models/ProviderSubscription';
import User from '../models/User';
import { sendToUser } from '../utils/eventBus';

interface AuthRequest extends Request {
    user?: any;
}

export default (...roles: string[]) => async (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!roles.includes(req.user.role)) return res.status(403).json({ message: 'Forbidden' });

    try {
        if (req.user.role === 'PROVIDER') {
            const overdueThreshold = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
            const services = await Service.find({ providerUserId: req.user.id }).select('_id');
            const serviceIds = services.map(s => s._id);
            const stalePayments = await ProviderSubscription.find({
                serviceId: { $in: serviceIds },
                status: 'PENDING',
                paymentSubmittedAt: { $lte: overdueThreshold }
            }).select('_id serviceId paymentSubmittedAt');
            if (stalePayments.length > 0) {
                const serviceIdsForNotice = Array.from(new Set(stalePayments.map(item => String(item.serviceId))));
                await ProviderSubscription.updateMany(
                    { _id: { $in: stalePayments.map(item => item._id) } },
                    {
                        status: 'DECLINED',
                        declineReason: 'Payment not verified within 14 days',
                        declinedAt: new Date(),
                        declinedBy: req.user.id
                    }
                );
                for (const serviceId of serviceIdsForNotice) {
                    const service = await Service.findById(serviceId).select('providerUserId');
                    if (service?.providerUserId) {
                        sendToUser(String(service.providerUserId), 'subscription-invoice-declined', {
                            reason: 'Payment not verified within 14 days'
                        });
                    }
                }
            }
            const unpaid = await ProviderSubscription.exists({
                serviceId: { $in: serviceIds },
                status: { $in: ['PENDING', 'DECLINED'] }
            });
            const overdue = await ProviderSubscription.exists({
                serviceId: { $in: serviceIds },
                status: 'PENDING',
                createdAt: { $lte: overdueThreshold }
            });

            if (overdue) {
                await User.findByIdAndUpdate(req.user.id, {
                    isFrozen: true,
                    frozenAt: new Date(),
                    frozenReason: 'Subscription payment overdue'
                });
                const allowSubmit = req.method === 'POST' && req.originalUrl.includes('/subscriptions/invoices/') && req.originalUrl.includes('/submit-payment');
                const allowGet = req.method === 'GET';
                if (!allowSubmit && !allowGet) {
                    return res.status(403).json({ message: 'Account frozen due to unpaid subscription invoices. Please submit payment.' });
                }
            } else {
                await User.findByIdAndUpdate(req.user.id, {
                    isFrozen: false,
                    frozenReason: null,
                    frozenAt: null
                });
            }

            if (unpaid) {
                const allowSubmit = req.method === 'POST' && req.originalUrl.includes('/subscriptions/invoices/') && req.originalUrl.includes('/submit-payment');
                const allowGet = req.method === 'GET';
                if (!allowSubmit && !allowGet) {
                    return res.status(403).json({ message: 'Pending subscription invoices must be settled before continuing.' });
                }
            }
        }

        next();
    } catch (error) {
        return res.status(500).json({ message: 'Authorization check failed' });
    }
};
