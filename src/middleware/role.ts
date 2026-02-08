import { Request, Response, NextFunction } from 'express';

interface AuthRequest extends Request {
    user?: any;
}

/**
 * Role-based access control middleware
 *
 * Tier-based subscription limits are enforced at the API endpoint level using subscriptionLimits.ts
 * This middleware only checks if the user has the required role to access the endpoint
 *
 * Note: Providers with PENDING subscriptions can still access all endpoints including payment.
 * Feature limits (services, appointments, desks) are enforced at the controller level, not here.
 */
export default (...roles: string[]) => async (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!roles.includes(req.user.role)) {
        return res.status(403).json({ message: 'Forbidden' });
    }

    next();
};
