import { Request, Response } from 'express';
import { Types } from 'mongoose';
import NoShowPolicy from '../models/NoShowPolicy.js';
import NoShowRecord from '../models/NoShowRecord.js';
import CustomerBlock from '../models/CustomerBlock.js';
import Service from '../models/Service.js';
import {
    getOrCreatePolicy,
    forgiveNoShow,
    liftBlock,
} from '../services/noShow.service.js';
import { logAudit } from '../utils/audit.js';

interface AuthRequest extends Request {
    user?: any;
}

const resolveProviderId = async (req: AuthRequest): Promise<string | null> => {
    if (req.user.role === 'PROVIDER') return req.user.id;
    if (req.user.role === 'STAFF') {
        const ids = Array.isArray(req.user.assignedServiceIds) ? req.user.assignedServiceIds : [];
        if (ids.length === 0) return null;
        const svc = await Service.findById(ids[0]).select('providerUserId').lean();
        return svc ? String(svc.providerUserId) : null;
    }
    return null;
};

export const getMyPolicy = async (req: AuthRequest, res: Response) => {
    try {
        const providerId = await resolveProviderId(req);
        if (!providerId) return res.status(403).json({ message: 'Provider scope required' });
        const policy = await getOrCreatePolicy(providerId);
        res.json({ policy });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const updateMyPolicy = async (req: AuthRequest, res: Response) => {
    try {
        const providerId = await resolveProviderId(req);
        if (!providerId) return res.status(403).json({ message: 'Provider scope required' });

        const allowed = ['graceMinutes', 'warnAtCount', 'blockAtCount', 'blockDurationDays', 'rollingWindowDays', 'sendSmsWarning', 'enabled'];
        const updates: any = {};
        for (const key of allowed) {
            if (req.body[key] !== undefined) updates[key] = req.body[key];
        }

        const policy = await NoShowPolicy.findOneAndUpdate(
            { providerId },
            { $set: updates },
            { upsert: true, new: true, setDefaultsOnInsert: true }
        );

        void logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'NO_SHOW_POLICY_UPDATE',
            resource: 'NoShowPolicy',
            resourceId: policy._id,
            details: updates,
        });

        res.json({ policy });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const listMyNoShowRecords = async (req: AuthRequest, res: Response) => {
    try {
        const providerId = await resolveProviderId(req);
        if (!providerId) return res.status(403).json({ message: 'Provider scope required' });

        const { customerId, forgiven, page = 1, limit = 20 } = req.query;
        const query: any = { providerId };
        if (customerId) query.customerId = customerId;
        if (forgiven !== undefined) query.forgiven = forgiven === 'true';

        const pageNum = Math.max(1, Number(page));
        const limitNum = Math.min(100, Math.max(1, Number(limit)));

        const [items, total] = await Promise.all([
            NoShowRecord.find(query)
                .populate('customerId', 'firstName fatherName phone')
                .populate('serviceId', 'name')
                .populate('appointmentId', 'appointmentDate')
                .sort({ recordedAt: -1 })
                .skip((pageNum - 1) * limitNum)
                .limit(limitNum)
                .lean(),
            NoShowRecord.countDocuments(query),
        ]);

        res.json({ items, total, page: pageNum, limit: limitNum });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const forgiveRecord = async (req: AuthRequest, res: Response) => {
    try {
        const providerId = await resolveProviderId(req);
        if (!providerId) return res.status(403).json({ message: 'Provider scope required' });

        const recordId = String(req.params.recordId);
        const record = await NoShowRecord.findById(recordId).lean();
        if (!record || String(record.providerId) !== providerId) {
            return res.status(404).json({ message: 'Record not found' });
        }

        const updated = await forgiveNoShow(recordId, req.user.id, req.body?.reason);

        void logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'NO_SHOW_FORGIVE',
            resource: 'NoShowRecord',
            resourceId: new Types.ObjectId(recordId),
            details: { reason: req.body?.reason },
        });

        res.json({ record: updated });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const listMyBlocks = async (req: AuthRequest, res: Response) => {
    try {
        const providerId = await resolveProviderId(req);
        if (!providerId) return res.status(403).json({ message: 'Provider scope required' });

        const { active } = req.query;
        const query: any = { providerId };
        if (active === 'true') {
            query.liftedAt = null;
            query.blockedUntil = { $gt: new Date() };
        }

        const blocks = await CustomerBlock.find(query)
            .populate('customerId', 'firstName fatherName phone')
            .sort({ blockedAt: -1 })
            .lean();

        res.json({ items: blocks });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const liftBlockById = async (req: AuthRequest, res: Response) => {
    try {
        const providerId = await resolveProviderId(req);
        if (!providerId) return res.status(403).json({ message: 'Provider scope required' });

        const blockId = String(req.params.blockId);
        const block = await CustomerBlock.findById(blockId).lean();
        if (!block || String(block.providerId) !== providerId) {
            return res.status(404).json({ message: 'Block not found' });
        }

        const updated = await liftBlock(blockId, req.user.id, req.body?.reason);

        void logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'CUSTOMER_BLOCK_LIFT',
            resource: 'CustomerBlock',
            resourceId: new Types.ObjectId(blockId),
            details: { reason: req.body?.reason },
        });

        res.json({ block: updated });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const manualBlockCustomer = async (req: AuthRequest, res: Response) => {
    try {
        const providerId = await resolveProviderId(req);
        if (!providerId) return res.status(403).json({ message: 'Provider scope required' });

        const { customerId, blockDurationDays = 30, reason } = req.body;
        if (!customerId) return res.status(400).json({ message: 'customerId required' });

        const blockedUntil = new Date(Date.now() + Number(blockDurationDays) * 24 * 60 * 60 * 1000);
        const block = await CustomerBlock.create({
            providerId,
            customerId,
            blockedAt: new Date(),
            blockedUntil,
            reason: 'MANUAL',
            liftReason: reason,
        });

        void logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'CUSTOMER_BLOCK_MANUAL',
            resource: 'CustomerBlock',
            resourceId: block._id,
            details: { customerId, blockDurationDays, reason },
        });

        res.json({ block });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};
