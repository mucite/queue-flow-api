import { Request, Response, NextFunction } from 'express';
import { canAddStaff, canAddService, getPlanForProvider } from '../services/subscription.service.js';
import { branchesFor, isUnlimited } from '../config/tiers.js';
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
            // Refuse rather than let a plan's limit slip because a check failed
            console.error('[TierLimit] check failed:', err.message);
            res.status(503).json({ error: 'LIMIT_CHECK_FAILED', message: 'Could not check your plan. Please try again.' });
        }
    };

export const enforceStaffLimit = enforce(canAddStaff, req => req.user?.id);
export const enforceServiceLimit = enforce(canAddService, req => req.user?.id);

/**
 * Branch-aware: only blocks when the new service would introduce a branch
 * that doesn't already exist for this provider.
 *
 * Also guards editing a service (PATCH /me/services/:id): moving it into a
 * new branch is the same as adding one. The service being edited is left out
 * of the count, so moving the only service of a branch elsewhere is allowed.
 * An edit that does not name a branch leaves it as it is and passes.
 */
export const enforceBranchLimit = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const providerId = req.user?.id;
        if (!providerId) return next();

        // Branches paid for: Multi-Branch can buy more than its three
        const plan = await getPlanForProvider(providerId);
        const limit = branchesFor(plan.tier.key, plan.branches);
        if (isUnlimited(limit)) return next();

        const editingId = req.params?.id;
        if (editingId && req.body?.branch === undefined) return next();

        const newBranch = (req.body?.branch && String(req.body.branch).trim()) || 'default';
        const services = await Service.find({
            providerUserId: providerId,
            deletedAt: null,
            ...(editingId ? { _id: { $ne: editingId } } : {}),
        }).select('branch').lean();
        const existing = new Set(services.map(s => s.branch || 'default'));

        if (existing.has(newBranch)) return next();

        if (existing.size >= limit) {
            return res.status(403).json({
                error: 'TIER_LIMIT_REACHED',
                message: plan.tier.extraBranchPriceEtb > 0
                    ? `All ${limit} branches you pay for are in use. Add a branch to your plan first.`
                    : 'This plan covers one branch. A second branch needs the Multi-Branch plan.',
                current: existing.size,
                limit,
            });
        }
        next();
    } catch (err: any) {
        console.error('[TierLimit] branch check failed:', err.message);
        res.status(503).json({ error: 'LIMIT_CHECK_FAILED', message: 'Could not check your plan. Please try again.' });
    }
};
