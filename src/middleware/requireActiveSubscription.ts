import { Request, Response, NextFunction } from 'express';
import { getProviderSubscription } from '../utils/subscriptionLimits.js';

interface AuthRequest extends Request {
    user?: {
        id: string;
        role: string;
    };
}

/**
 * Middleware to ensure provider has an active subscription
 * Blocks access if subscription is PENDING (waiting for payment)
 */
export const requireActiveSubscription = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction
) => {
    try {
        const providerId = req.user?.id;

        if (!providerId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const subscription = await getProviderSubscription(providerId);

        // Allow FREE tier regardless of status (FREE is always active if approved)
        if (subscription.tier === 'FREE') {
            if (subscription.status !== 'ACTIVE') {
                return res.status(403).json({
                    message: 'Your account is pending approval. Please wait for admin activation.'
                });
            }
            return next();
        }

        // For STANDARD/PRO tiers, check if payment is pending
        if (subscription.status === 'PENDING') {
            return res.status(402).json({
                message: 'Payment required. Please complete your subscription payment to access this feature.',
                requiresPayment: true,
                tier: subscription.tier
            });
        }

        // Check if subscription is active
        if (subscription.status !== 'ACTIVE') {
            return res.status(403).json({
                message: `Subscription ${subscription.status.toLowerCase()}. Please renew your subscription.`,
                status: subscription.status
            });
        }

        next();
    } catch (error: any) {
        console.error('Subscription check error:', error);
        res.status(500).json({ message: 'Failed to verify subscription status' });
    }
};

export default requireActiveSubscription;
