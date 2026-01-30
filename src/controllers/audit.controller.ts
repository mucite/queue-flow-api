import { Request, Response } from 'express';
import AuditLog from '../models/AuditLog.js';

interface AuthRequest extends Request {
    user?: any;
}

/**
 * Get audit logs for the current user
 * Available to all authenticated users
 */
export const getMyAuditLogs = async (req: AuthRequest, res: Response) => {
    try {
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const skip = (page - 1) * limit;
        const action = req.query.action ? String(req.query.action) : undefined;

        const query: any = { userId: req.user.id };
        if (action) {
            query.action = action;
        }

        const [logs, total] = await Promise.all([
            AuditLog.find(query)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .select('-userAgent')
                .lean(),
            AuditLog.countDocuments(query)
        ]);

        res.json({ items: logs, total, page, limit });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get all audit logs (Admin only)
 */
export const getAllAuditLogs = async (req: AuthRequest, res: Response) => {
    try {
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const skip = (page - 1) * limit;
        const userId = req.query.userId ? String(req.query.userId) : undefined;
        const userRole = req.query.userRole ? String(req.query.userRole) : undefined;
        const action = req.query.action ? String(req.query.action) : undefined;
        const resource = req.query.resource ? String(req.query.resource) : undefined;
        const status = req.query.status ? String(req.query.status) : undefined;

        const query: any = {};
        if (userId) query.userId = userId;
        if (userRole) query.userRole = userRole;
        if (action) query.action = action;
        if (resource) query.resource = resource;
        if (status) query.status = status;

        const [logs, total] = await Promise.all([
            AuditLog.find(query)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .populate('userId', 'firstName fatherName phone role')
                .lean(),
            AuditLog.countDocuments(query)
        ]);

        res.json({ items: logs, total, page, limit });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get audit logs for a specific resource (Admin only)
 */
export const getResourceAuditLogs = async (req: AuthRequest, res: Response) => {
    try {
        const { resourceId } = req.params;
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const skip = (page - 1) * limit;

        const [logs, total] = await Promise.all([
            AuditLog.find({ resourceId })
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .populate('userId', 'firstName fatherName phone role')
                .lean(),
            AuditLog.countDocuments({ resourceId })
        ]);

        res.json({ items: logs, total, page, limit });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get audit statistics (Admin only)
 */
export const getAuditStats = async (req: AuthRequest, res: Response) => {
    try {
        const timeframe = req.query.timeframe ? String(req.query.timeframe) : '24h';

        let startDate = new Date();
        switch (timeframe) {
            case '1h':
                startDate.setHours(startDate.getHours() - 1);
                break;
            case '24h':
                startDate.setHours(startDate.getHours() - 24);
                break;
            case '7d':
                startDate.setDate(startDate.getDate() - 7);
                break;
            case '30d':
                startDate.setDate(startDate.getDate() - 30);
                break;
            default:
                startDate.setHours(startDate.getHours() - 24);
        }

        const [
            totalEvents,
            eventsByAction,
            eventsByRole,
            failedEvents,
            recentEvents
        ] = await Promise.all([
            AuditLog.countDocuments({ createdAt: { $gte: startDate } }),
            AuditLog.aggregate([
                { $match: { createdAt: { $gte: startDate } } },
                { $group: { _id: '$action', count: { $sum: 1 } } },
                { $sort: { count: -1 } },
                { $limit: 10 }
            ]),
            AuditLog.aggregate([
                { $match: { createdAt: { $gte: startDate } } },
                { $group: { _id: '$userRole', count: { $sum: 1 } } },
                { $sort: { count: -1 } }
            ]),
            AuditLog.countDocuments({ createdAt: { $gte: startDate }, status: 'FAILED' }),
            AuditLog.find({ createdAt: { $gte: startDate } })
                .sort({ createdAt: -1 })
                .limit(10)
                .populate('userId', 'firstName fatherName phone role')
                .lean()
        ]);

        res.json({
            timeframe,
            totalEvents,
            eventsByAction,
            eventsByRole,
            failedEvents,
            recentEvents
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get audit logs for provider's services (Provider only)
 */
export const getProviderServiceAuditLogs = async (req: AuthRequest, res: Response) => {
    try {
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const skip = (page - 1) * limit;

        // Get all service-related actions for services owned by this provider
        const query: any = {
            userRole: 'PROVIDER',
            userId: req.user.id,
            action: {
                $in: [
                    'SERVICE_CREATE', 'SERVICE_UPDATE', 'SERVICE_DELETE',
                    'STAFF_CREATE', 'STAFF_UPDATE', 'STAFF_DELETE'
                ]
            }
        };

        const [logs, total] = await Promise.all([
            AuditLog.find(query)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            AuditLog.countDocuments(query)
        ]);

        res.json({ items: logs, total, page, limit });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};