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

        // New filters for phased rollout
        const category = req.query.category ? String(req.query.category) : undefined;
        const priority = req.query.priority ? Number(req.query.priority) : undefined;
        const onlyActive = req.query.onlyActive !== 'false'; // Default true for customers
        const subCity = req.query.subCity ? String(req.query.subCity) : undefined;
        const woreda = req.query.woreda ? String(req.query.woreda) : undefined;
        const groupByCategory = req.query.groupByCategory === 'true';

        let query: any = showAll ? { deletedAt: null } : { status: 'ACTIVE', deletedAt: null };

        // Filter by active status (customers should only see active services)
        if (onlyActive && !showAll) {
            query.isActive = true;
        }

        // Filter by category
        if (category) {
            query.category = category;
        }

        // Filter by priority (1 = MVP, 2 = Phase 2, 3 = Phase 3)
        if (priority) {
            query.priority = priority;
        }

        // Filter by location
        if (subCity) {
            query.subCity = subCity;
        }
        if (woreda) {
            query.woreda = woreda;
        }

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
                    { branch: new RegExp(searchQuery, 'i') },
                    ...(providerIds.length > 0 ? [{ providerUserId: { $in: providerIds } }] : [])
                ]
            };
        }

        // Group by category if requested (useful for frontend UI)
        if (groupByCategory) {
            const grouped = await Service.aggregate([
                { $match: query },
                {
                    $group: {
                        _id: '$category',
                        services: {
                            $push: {
                                _id: '$_id',
                                name: '$name',
                                branch: '$branch',
                                subCity: '$subCity',
                                woreda: '$woreda',
                                address: '$address',
                                bookingFee: '$bookingFee',
                                deskCount: '$deskCount',
                                dailyCapacity: '$dailyCapacity',
                                slotInterval: '$slotInterval',
                                availableDays: '$availableDays',
                                startTime: '$startTime',
                                endTime: '$endTime',
                                priority: '$priority',
                                isActive: '$isActive'
                            }
                        },
                        count: { $sum: 1 }
                    }
                },
                { $sort: { '_id': 1 } }
            ]);

            return res.json({
                groupedByCategory: true,
                categories: grouped,
                total: grouped.reduce((sum, cat) => sum + cat.count, 0)
            });
        }

        const [services, total] = await Promise.all([
            Service.find(query)
                .skip(skip)
                .limit(limit)
                .populate('providerUserId', 'firstName fatherName businessName phone')
                .sort({ priority: 1, createdAt: -1 }) // Sort by priority first, then creation date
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

/**
 * Get MVP services (Priority 1, Active only)
 * For customer-facing app launch
 */
export const getMvpServices = async (req: Request, res: Response) => {
    try {
        const subCity = req.query.subCity ? String(req.query.subCity) : undefined;
        const woreda = req.query.woreda ? String(req.query.woreda) : undefined;

        const query: any = {
            priority: 1,
            isActive: true,
            status: 'ACTIVE',
            deletedAt: null
        };

        if (subCity) query.subCity = subCity;
        if (woreda) query.woreda = woreda;

        const services = await Service.find(query)
            .select('name branch category subCity woreda address bookingFee deskCount dailyCapacity slotInterval availableDays startTime endTime')
            .sort({ category: 1, name: 1 })
            .lean();

        // Group by category for easier frontend rendering
        const groupedByCategory = services.reduce((acc: any, service: any) => {
            const cat = service.category || 'OTHER';
            if (!acc[cat]) {
                acc[cat] = [];
            }
            acc[cat].push(service);
            return acc;
        }, {});

        res.json({
            total: services.length,
            services,
            groupedByCategory
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

/**
 * Get service categories with counts
 * Useful for frontend navigation/filtering
 */
export const getServiceCategories = async (req: Request, res: Response) => {
    try {
        const onlyActive = req.query.onlyActive !== 'false';
        const subCity = req.query.subCity ? String(req.query.subCity) : undefined;
        const woreda = req.query.woreda ? String(req.query.woreda) : undefined;

        const query: any = {
            status: 'ACTIVE',
            deletedAt: null
        };

        if (onlyActive) {
            query.isActive = true;
        }
        if (subCity) query.subCity = subCity;
        if (woreda) query.woreda = woreda;

        const categories = await Service.aggregate([
            { $match: query },
            {
                $group: {
                    _id: '$category',
                    count: { $sum: 1 },
                    avgBookingFee: { $avg: '$bookingFee' },
                    totalCapacity: { $sum: '$dailyCapacity' }
                }
            },
            { $sort: { count: -1 } }
        ]);

        const categoryLabels: Record<string, { icon: string; label: string }> = {
            'PASSPORT_IMMIGRATION': { icon: '📘', label: 'Passport & Immigration' },
            'TRANSPORT_VEHICLES': { icon: '🚗', label: 'Transport & Vehicles' },
            'CIVIL_REGISTRATION': { icon: '📋', label: 'Birth & Legal Documents' },
            'TAX_REVENUE': { icon: '💼', label: 'Tax & Revenue' },
            'MAJOR_HOSPITALS': { icon: '🏥', label: 'Major Hospitals' },
            'BUSINESS_TRADE': { icon: '💰', label: 'Business & Trade' },
            'BANKING_FINANCE': { icon: '🏦', label: 'Banking & Finance' },
            'EMBASSY_CONSULAR': { icon: '🌍', label: 'Embassy Services' },
            'LEGAL_NOTARY': { icon: '⚖️', label: 'Legal & Notary' },
            'LAND_PROPERTY': { icon: '🏘️', label: 'Land & Property' },
            'OTHER': { icon: '📦', label: 'Other Services' }
        };

        const categoriesWithLabels = categories.map(cat => ({
            category: cat._id,
            ...categoryLabels[cat._id] || { icon: '📦', label: cat._id },
            count: cat.count,
            avgBookingFee: Math.round(cat.avgBookingFee),
            totalCapacity: cat.totalCapacity
        }));

        res.json({
            total: categories.length,
            categories: categoriesWithLabels
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};
