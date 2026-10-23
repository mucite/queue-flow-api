import { Request, Response } from 'express';
import AuditLog from '../models/AuditLog.js';

interface AuthRequest extends Request {
    user?: any;
}

/** The platform admin's audit log, newest first, with optional filters. */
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
