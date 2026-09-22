import { Request, Response } from 'express';
import Service from '../models/Service.js';
import { cacheService } from '../services/cache.service.js';
import { ensureSlugsForServices } from '../utils/slug.js';

interface AuthRequest extends Request {
    user?: any;
}

/**
 * Admin Controller for Service Rollout Management
 * Handles phased rollout of new services
 */

/**
 * Activate a service (make it visible to customers)
 * POST /api/admin/services/:id/activate
 */
export const activateService = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;

        const service = await Service.findById(id);
        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }

        if (service.deletedAt) {
            return res.status(400).json({ message: 'Cannot activate deleted service' });
        }

        // Update service
        service.isActive = true;
        service.status = 'ACTIVE';
        if (!service.goLiveDate) {
            service.goLiveDate = new Date();
        }
        await service.save();

        // Going live and being findable were two separate events. Both creation
        // paths assign a slug, but anything predating that feature only ever got
        // one if its provider happened to open the dashboard's services tab,
        // which is where the lazy backfill lives. Until then the service was
        // bookable and absent from the directory, the sitemap and search.
        const slugged = await ensureSlugsForServices([service._id]);
        if (slugged) console.log(`[Admin] assigned a public slug to ${service._id} on activation`);

        // Invalidate service list cache
        await cacheService.invalidateServiceList('services:list:*');

        res.json({
            message: `Service "${service.name} - ${service.branch}" activated successfully`,
            service
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

/**
 * Deactivate a service (hide from customers, but keep data)
 * POST /api/admin/services/:id/deactivate
 */
export const deactivateService = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const { reason } = req.body;

        const service = await Service.findById(id);
        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }

        service.isActive = false;
        await service.save();

        // Invalidate service list cache
        await cacheService.invalidateServiceList('services:list:*');

        res.json({
            message: `Service "${service.name} - ${service.branch}" deactivated`,
            reason: reason || 'No reason provided',
            service
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

/**
 * Bulk activate services by priority
 * POST /api/admin/services/activate-by-priority
 * Body: { priority: 1 }
 */
export const bulkActivateByPriority = async (req: AuthRequest, res: Response) => {
    try {
        const { priority } = req.body;

        if (!priority || ![1, 2, 3].includes(priority)) {
            return res.status(400).json({ message: 'Valid priority (1, 2, or 3) is required' });
        }

        // The ids are read first because updateMany cannot mint a slug per
        // document, and a bulk activation was therefore able to put a whole
        // priority tier live with no slugs at all.
        const activating = await Service.find({
            priority,
            status: 'PENDING',
            deletedAt: null
        }).select('_id').lean();

        const result = await Service.updateMany(
            {
                priority,
                status: 'PENDING',
                deletedAt: null
            },
            {
                $set: {
                    isActive: true,
                    status: 'ACTIVE',
                    goLiveDate: new Date()
                }
            }
        );

        const slugged = await ensureSlugsForServices(activating.map(s => s._id));
        if (slugged) console.log(`[Admin] assigned public slugs to ${slugged} of ${activating.length} activated services`);

        // Invalidate service list cache after bulk activation
        await cacheService.invalidateServiceList('services:list:*');

        res.json({
            message: `Activated ${result.modifiedCount} services with priority ${priority}`,
            modifiedCount: result.modifiedCount
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

/**
 * Get rollout status overview
 * GET /api/admin/services/rollout-status
 */
export const getRolloutStatus = async (req: AuthRequest, res: Response) => {
    try {
        const stats = await Service.aggregate([
            { $match: { deletedAt: null } },
            {
                $group: {
                    _id: {
                        priority: '$priority',
                        isActive: '$isActive',
                        status: '$status'
                    },
                    count: { $sum: 1 },
                    services: {
                        $push: {
                            _id: '$_id',
                            name: '$name',
                            branch: '$branch',
                            category: '$category',
                            goLiveDate: '$goLiveDate'
                        }
                    }
                }
            },
            { $sort: { '_id.priority': 1 } }
        ]);

        // Organize by priority
        const byPriority = {
            priority1: {
                active: 0,
                pending: 0,
                declined: 0,
                services: [] as any[]
            },
            priority2: {
                active: 0,
                pending: 0,
                declined: 0,
                services: [] as any[]
            },
            priority3: {
                active: 0,
                pending: 0,
                declined: 0,
                services: [] as any[]
            }
        };

        stats.forEach(stat => {
            const priority = stat._id.priority || 3;
            const status = stat._id.status.toLowerCase();
            const isActive = stat._id.isActive;
            const key = `priority${priority}` as keyof typeof byPriority;

            if (isActive && status === 'active') {
                byPriority[key].active += stat.count;
                byPriority[key].services.push(...stat.services.filter((s: any) => s));
            } else if (status === 'pending') {
                byPriority[key].pending += stat.count;
            } else if (status === 'declined') {
                byPriority[key].declined += stat.count;
            }
        });

        const [totalActive, totalPending] = await Promise.all([
            Service.countDocuments({ isActive: true, status: 'ACTIVE', deletedAt: null }),
            Service.countDocuments({ isActive: false, status: 'PENDING', deletedAt: null })
        ]);

        res.json({
            summary: {
                totalActive,
                totalPending,
                readyForCustomers: totalActive
            },
            byPriority,
            phases: {
                mvp: {
                    name: 'MVP Launch',
                    priority: 1,
                    description: 'Critical 5 services with highest pain points',
                    active: byPriority.priority1.active,
                    pending: byPriority.priority1.pending
                },
                phase2: {
                    name: 'Scale to 10',
                    priority: 2,
                    description: 'Expand to additional locations and service types',
                    active: byPriority.priority2.active,
                    pending: byPriority.priority2.pending
                },
                phase3: {
                    name: 'Full Rollout',
                    priority: 3,
                    description: 'All remaining services',
                    active: byPriority.priority3.active,
                    pending: byPriority.priority3.pending
                }
            }
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

/**
 * Update service priority or category
 * PATCH /api/admin/services/:id/metadata
 */
export const updateServiceMetadata = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const { priority, category, branch } = req.body;

        const updateFields: any = {};
        if (priority) updateFields.priority = priority;
        if (category) updateFields.category = category;
        if (branch !== undefined) updateFields.branch = branch;

        const service = await Service.findByIdAndUpdate(
            id,
            { $set: updateFields },
            { returnDocument: 'after', runValidators: true }
        );

        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }

        // Invalidate service list cache
        await cacheService.invalidateServiceList('services:list:*');

        res.json({
            message: 'Service metadata updated',
            service
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

/**
 * Get services pending activation (for review)
 * GET /api/admin/services/pending-activation
 */
export const getPendingActivation = async (req: AuthRequest, res: Response) => {
    try {
        const priority = req.query.priority ? Number(req.query.priority) : undefined;

        const query: any = {
            isActive: false,
            status: 'PENDING',
            deletedAt: null
        };

        if (priority) {
            query.priority = priority;
        }

        const services = await Service.find(query)
            .select('name branch category priority subCity woreda address deskCount dailyCapacity')
            .sort({ priority: 1, createdAt: 1 })
            .lean();

        res.json({
            total: services.length,
            services
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};