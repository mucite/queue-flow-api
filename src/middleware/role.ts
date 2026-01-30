import { Request, Response, NextFunction } from 'express';
import Service from '../models/Service.js';
import ProviderSubscription from '../models/ProviderSubscription.js';
import User from '../models/User.js';
import { sendToUser } from '../utils/eventBus.js';
import { getProviderStatus, setProviderStatus, invalidateProviderStatus } from '../utils/providerStatusCache.js';

interface AuthRequest extends Request {
    user?: any;
}

export default (...roles: string[]) => async (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!roles.includes(req.user.role)) return res.status(403).json({ message: 'Forbidden' });

    try {
        if (req.user.role === 'PROVIDER') {
            // Check cache first to avoid 5+ DB queries on every request
            const cached = await getProviderStatus(req.user.id);
            if (cached) {
                // Allow payment and GET requests even if frozen/unpaid
                const allowPayment = req.method === 'POST' && req.originalUrl.includes('/subscriptions/pay');
                const allowGet = req.method === 'GET';

                if (cached.hasOverdue && !allowPayment && !allowGet) {
                    return res.status(403).json({ message: 'Account frozen due to unpaid subscription invoices. Please pay your invoices.' });
                }
                if (cached.hasUnpaid && !allowPayment && !allowGet) {
                    return res.status(403).json({ message: 'Pending subscription invoices must be settled before continuing.' });
                }
                return next();
            }

            // Cache miss - run full subscription check
            const overdueThreshold = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
            const services = await Service.find({ providerUserId: req.user.id }).select('_id');
            const serviceIds = services.map(s => s._id);

            // Check for unpaid invoices (PENDING or DECLINED status)
            const unpaid = await ProviderSubscription.exists({
                serviceId: { $in: serviceIds },
                status: { $in: ['PENDING', 'DECLINED'] }
            });

            // Check for overdue invoices (PENDING for more than 14 days)
            const overdue = await ProviderSubscription.exists({
                serviceId: { $in: serviceIds },
                status: 'PENDING',
                createdAt: { $lte: overdueThreshold }
            });

            // Update provider frozen status based on overdue invoices
            if (overdue) {
                await User.findByIdAndUpdate(req.user.id, {
                    isFrozen: true,
                    frozenAt: new Date(),
                    frozenReason: 'Subscription payment overdue'
                });
            } else {
                await User.findByIdAndUpdate(req.user.id, {
                    isFrozen: false,
                    frozenReason: null,
                    frozenAt: null
                });
            }

            // Cache the result (2-minute TTL to minimize stale data)
            await setProviderStatus(req.user.id, !!unpaid, !!overdue);

            // Allow payment and GET requests even if frozen/unpaid
            const allowPayment = req.method === 'POST' && req.originalUrl.includes('/subscriptions/pay');
            const allowGet = req.method === 'GET';

            if (overdue && !allowPayment && !allowGet) {
                return res.status(403).json({ message: 'Account frozen due to unpaid subscription invoices. Please pay your invoices.' });
            }
            if (unpaid && !allowPayment && !allowGet) {
                return res.status(403).json({ message: 'Pending subscription invoices must be settled before continuing.' });
            }
        }

        next();
    } catch (error) {
        return res.status(500).json({ message: 'Authorization check failed' });
    }
};
