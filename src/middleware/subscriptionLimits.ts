import { Request, Response, NextFunction } from 'express';
import { canCreateService, canAddDesk, canAddStaff, canBookAppointment } from '../utils/subscriptionLimits.js';

/**
 * Middleware to check if provider can create a new service
 */
export const checkCanCreateService = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const providerId = (req as any).user?.id;
        if (!providerId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const check = await canCreateService(providerId);

        if (!check.allowed) {
            return res.status(403).json({
                message: check.reason,
                code: 'SUBSCRIPTION_LIMIT_REACHED',
                upgradeRequired: true
            });
        }

        next();
    } catch (error: any) {
        console.error('Check service limit error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Middleware to check if provider can add desks (used when updating service)
 */
export const checkCanAddDesk = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const providerId = (req as any).user?.id;
        if (!providerId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const { deskCount } = req.body;
        if (!deskCount || deskCount <= 1) {
            // No check needed for 1 desk or less
            return next();
        }

        const check = await canAddDesk(providerId, deskCount);

        if (!check.allowed) {
            return res.status(403).json({
                message: check.reason,
                code: 'SUBSCRIPTION_LIMIT_REACHED',
                upgradeRequired: true
            });
        }

        next();
    } catch (error: any) {
        console.error('Check desk limit error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Middleware to check if provider can add a staff member
 */
export const checkCanAddStaff = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const providerId = (req as any).user?.id;
        if (!providerId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const check = await canAddStaff(providerId);

        if (!check.allowed) {
            return res.status(403).json({
                message: check.reason,
                code: 'SUBSCRIPTION_LIMIT_REACHED',
                upgradeRequired: true
            });
        }

        next();
    } catch (error: any) {
        console.error('Check staff limit error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Middleware to check if provider can book appointments (for customer booking)
 * This checks the provider's appointment limit, not the customer
 */
export const checkCanBookAppointment = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { serviceId } = req.body;
        if (!serviceId) {
            return res.status(400).json({ message: 'serviceId is required' });
        }

        // Get service to find provider (read-only, use .lean())
        const Service = require('../models/Service').default;
        const service = await Service.findById(serviceId).select('providerUserId').lean();

        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }

        const providerId = service.providerUserId;
        const check = await canBookAppointment(providerId);

        if (!check.allowed) {
            return res.status(403).json({
                message: 'This service has reached its monthly booking limit. Please contact the service provider.',
                code: 'PROVIDER_LIMIT_REACHED',
                upgradeRequired: false // Don't show this to customers
            });
        }

        // Attach check info to request for logging
        (req as any).subscriptionCheck = check;

        next();
    } catch (error: any) {
        console.error('Check appointment limit error:', error);
        res.status(500).json({ message: error.message });
    }
};