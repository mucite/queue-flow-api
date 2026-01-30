import { Request, Response } from 'express';
import Service from '../models/Service.js';
import User from '../models/User.js';

export const getServices = async (req: Request, res: Response) => {
    try {
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const skip = (page - 1) * limit;
        const showAll = req.query.showAll === 'true'; // Admin can see all services
        const searchQuery = req.query.q ? String(req.query.q).trim() : '';

        let query: any = showAll ? { deletedAt: null } : { status: 'ACTIVE', deletedAt: null };

        // Add search functionality
        if (searchQuery) {
            // First, search for matching providers
            const matchingProviders = await User.find({
                role: 'PROVIDER',
                $or: [
                    { firstName: new RegExp(searchQuery, 'i') },
                    { fatherName: new RegExp(searchQuery, 'i') },
                    { businessName: new RegExp(searchQuery, 'i') },
                    { phone: new RegExp(searchQuery, 'i') }
                ]
            }).select('_id').lean();

            const providerIds = matchingProviders.map(p => p._id);

            // Build query that searches both service fields and provider matches
            query = {
                ...query,
                $or: [
                    { name: new RegExp(searchQuery, 'i') },
                    { providerName: new RegExp(searchQuery, 'i') },
                    { subCity: new RegExp(searchQuery, 'i') },
                    { woreda: new RegExp(searchQuery, 'i') },
                    { address: new RegExp(searchQuery, 'i') },
                    { buildingName: new RegExp(searchQuery, 'i') },
                    ...(providerIds.length > 0 ? [{ providerUserId: { $in: providerIds } }] : [])
                ]
            };
        }

        const [services, total] = await Promise.all([
            Service.find(query)
                .skip(skip)
                .limit(limit)
                .populate('providerUserId', 'firstName fatherName businessName phone')
                .sort({ createdAt: -1 })
                .lean(),
            Service.countDocuments(query)
        ]);

        res.json({ items: services, total, page, limit });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

export const updateService = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { status } = req.body;

        // Validate status
        if (status && !['PENDING', 'ACTIVE', 'DECLINED'].includes(status)) {
            return res.status(400).json({ message: 'Invalid status' });
        }

        const service = await Service.findByIdAndUpdate(
            id,
            { status },
            { new: true, runValidators: true }
        );

        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }

        res.json(service);
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};
