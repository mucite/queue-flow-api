import { Request, Response, NextFunction } from 'express';
import { canAddStaff, canAddService, canCreateAppointment, getTierForProvider } from '../services/subscription.service.js';
import { isUnlimited } from '../config/tiers.js';
import Service from '../models/Service.js';

type AuthRequest = Request & { user?: any };

type LimitChecker = (providerId: string) => Promise<{ allowed: boolean; reason?: string; current: number; limit: number; unlimited: boolean }>;

const enforce = (checker: LimitChecker, providerIdFromReq: (req: AuthRequest) => string | undefined) =>
    async (req: AuthRequest, res: Response, next: NextFunction) => {
        try {
            const providerId = providerIdFromReq(req);
            if (!providerId) return next();
            const check = await checker(providerId);
            if (!check.allowed) {
                return res.status(403).json({
                    error: 'TIER_LIMIT_REACHED',
                    message: check.reason,
                    current: check.current,
                    limit: check.limit,
                });
            }
            next();
        } catch (err: any) {
            console.error('[TierLimit] check failed:', err.message);
            next();
        }
    };

export const enforceStaffLimit = enforce(canAddStaff, req => req.user?.id);
export const enforceServiceLimit = enforce(canAddService, req => req.user?.id);

/**
 * Branch-aware: only blocks when the new service would introduce a branch
 * that doesn't already exist for this provider.
 */
export const enforceBranchLimit = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const providerId = req.user?.id;
        if (!providerId) return next();

        const tier = await getTierForProvider(providerId);
        if (isUnlimited(tier.maxBranches)) return next();

        const newBranch = (req.body?.branch && String(req.body.branch).trim()) || 'default';
        const services = await Service.find({ providerUserId: providerId, deletedAt: null })
            .select('branch').lean();
        const existing = new Set(services.map(s => s.branch || 'default'));

        if (existing.has(newBranch)) return next();

        if (existing.size >= tier.maxBranches) {
            return res.status(403).json({
                error: 'TIER_LIMIT_REACHED',
                message: `Branch limit reached (${existing.size}/${tier.maxBranches}). Upgrade your plan to add more branches.`,
                current: existing.size,
                limit: tier.maxBranches,
            });
        }
        next();
    } catch (err: any) {
        console.error('[TierLimit] branch check failed:', err.message);
        next();
    }
};

export const enforceAppointmentLimitByService = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const serviceId = req.body?.serviceId || req.params?.serviceId;
        if (!serviceId) return next();
        const { default: Service } = await import('../models/Service.js');
        const service = await Service.findById(serviceId).select('providerUserId').lean();
        if (!service?.providerUserId) return next();
        const check = await canCreateAppointment(String(service.providerUserId));
        if (!check.allowed) {
            return res.status(403).json({
                error: 'TIER_LIMIT_REACHED',
                message: 'This business has reached its monthly appointment limit. Please try again next month.',
                current: check.current,
                limit: check.limit,
            });
        }
        next();
    } catch (err: any) {
        console.error('[TierLimit] appointment check failed:', err.message);
        next();
    }
};
