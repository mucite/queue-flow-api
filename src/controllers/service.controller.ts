import { Request, Response } from 'express';
import Service from '../models/Service';

export const getServices = async (req: Request, res: Response) => {
    try {
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const skip = (page - 1) * limit;

        const [services, total] = await Promise.all([
            Service.find({ status: 'ACTIVE', deletedAt: null })
                .skip(skip)
                .limit(limit)
                .lean(),
            Service.countDocuments({ status: 'ACTIVE', deletedAt: null })
        ]);

        res.json({ items: services, total, page, limit });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};
