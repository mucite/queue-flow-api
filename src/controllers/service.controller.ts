import { Request, Response } from 'express';
import crypto from 'crypto';
import Service from '../models/Service.js';
import Appointment from '../models/Appointment.js';
import User from '../models/User.js';
import { cacheService } from '../services/cache.service.js';
import { QueryOptimizer, projections } from '../utils/queryOptimizer.js';
import { getCatalogProviderScope, getTelegramProviderScope, type ProviderScope } from '../services/subscription.service.js';

/**
 * Stable cache-key fragment for a provider scope. Includes the operator, since
 * an allow-list and a deny-list over the same ids select opposite sets, and
 * sorts the ids so Mongo returning them in a different order does not churn
 * the key and defeat caching.
 */
const describeScope = (scope: ProviderScope): string => {
    if (scope === null) return 'all';
    const op = '$in' in scope ? 'in' : 'nin';
    const ids = ('$in' in scope ? scope.$in : scope.$nin).map(String).sort();
    return `${op}:${crypto.createHash('sha1').update(ids.join(',')).digest('hex').slice(0, 12)}`;
};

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
        const telegramOnly = req.query.telegramOnly === 'true';

        let query: any = showAll ? { deletedAt: null } : { status: 'ACTIVE', deletedAt: null };

        // The set of providers a caller may see depends on subscription state,
        // which changes independently of the request parameters. It is captured
        // here so it can be folded into the cache key below.
        // A null scope means no provider restriction applies at all.
        let providerScope: ProviderScope = null;
        if (telegramOnly) {
            providerScope = await getTelegramProviderScope();
        } else if (!showAll) {
            providerScope = await getCatalogProviderScope();
        }
        if (providerScope !== null) {
            query.providerUserId = providerScope;
        }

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

        if (searchQuery) {
            const isPhoneSearch = /^\d+$/.test(searchQuery);

            if (isPhoneSearch) {
                const matchingProviders = await User.find({
                    role: 'PROVIDER',
                    phone: new RegExp(searchQuery)
                }).select('_id').limit(50).lean();

                const providerIds = matchingProviders.map(p => p._id);
                if (providerIds.length > 0) {
                    query = {
                        ...query,
                        providerUserId: { $in: providerIds }
                    };
                }
            } else {
                const matchingProviders = await User.find(
                    {
                        role: 'PROVIDER',
                        $text: { $search: searchQuery }
                    },
                    { score: { $meta: 'textScore' } }
                )
                .select('_id')
                .limit(100)
                .lean();

                const providerIds = matchingProviders.map(p => p._id);

                // Substring match so partial words find results ("dent" -> "Dental").
                // $text cannot sit in an $or next to unindexed clauses, which made
                // the planner reject every search longer than two characters.
                const pattern = new RegExp(searchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
                const searchConditions: any[] = ['name', 'providerName', 'branch', 'area', 'landmark', 'address', 'subCity']
                    .map(field => ({ [field]: pattern }));

                if (providerIds.length > 0) {
                    searchConditions.push({ providerUserId: { $in: providerIds } });
                }

                query = {
                    ...query,
                    $or: searchConditions
                };
            }
        }

        // Group by category if requested (useful for frontend UI)
        if (groupByCategory) {
            const grouped = await Service.aggregate([
                { $match: query },
                // Customers pick by business ("which salon?"), so every card needs
                // the provider's name; fall back to the account's business name for
                // services saved without one.
                { $lookup: { from: 'users', localField: 'providerUserId', foreignField: '_id', as: 'providerData', pipeline: [{ $project: { businessName: 1 } }] } },
                {
                    $group: {
                        _id: '$category',
                        services: {
                            $push: {
                                _id: '$_id',
                                name: '$name',
                                providerName: {
                                    $cond: [
                                        { $gt: [{ $strLenCP: { $trim: { input: { $ifNull: ['$providerName', ''] } } } }, 0] },
                                        '$providerName',
                                        { $arrayElemAt: ['$providerData.businessName', 0] },
                                    ],
                                },
                                category: '$category',
                                branch: '$branch',
                                buildingName: '$buildingName',
                                subCity: '$subCity',
                                woreda: '$woreda',
                                address: '$address',
                                area: '$area',
                                landmark: '$landmark',
                                mapUrl: '$mapUrl',
                                deskCount: '$deskCount',
                                dailyCapacity: '$dailyCapacity',
                                slotInterval: '$slotInterval',
                                availableDays: '$availableDays',
                                startTime: '$startTime',
                                endTime: '$endTime',
                                breakPeriods: '$breakPeriods',
                                priority: '$priority',
                                isActive: '$isActive',
                                requireIdVerification: '$requireIdVerification',
                                acceptedIdTypes: '$acceptedIdTypes'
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

        // telegramOnly and the resolved provider gate MUST be part of the key.
        // Without them, a Telegram-only listing and a normal one shared a key and
        // served each other's results, and a list built while no provider held an
        // active subscription stayed cached for the full 5-minute TTL — surfacing
        // as an empty service list (and so an empty location picker) on /book.
        const providerGateFingerprint = describeScope(providerScope);

        const cacheKey = `services:list:${JSON.stringify({
            page,
            limit,
            showAll,
            category,
            priority,
            onlyActive,
            subCity,
            woreda,
            searchQuery,
            telegramOnly,
            providerGate: providerGateFingerprint
        })}`;

        const shouldCache = !groupByCategory && !searchQuery;
        if (shouldCache) {
            const cached = await cacheService.getServiceList(cacheKey);
            if (cached) {
                return res.json(cached);
            }
        }

        const projection = {};
        const sortOptions: any = { priority: 1, createdAt: -1 };

        const [services, total] = await Promise.all([
            Service.find(query, projection)
                .skip(skip)
                .limit(limit)
                .populate('providerUserId', projections.user.profile)
                .sort(sortOptions)
                .lean(),
            QueryOptimizer.fastCount(Service, query)
        ]);

        const result = { items: services, total, page, limit };

        // Cache the result for future requests
        if (shouldCache) {
            await cacheService.setServiceList(cacheKey, result);
        }

        res.json(result);
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

/**
 * Invalidate every cache that can hold a stale copy of a service.
 */
const invalidateServiceCaches = async (providerUserId?: unknown) => {
    await cacheService.invalidateServiceList('services:list:*');
    if (providerUserId) {
        await cacheService.del(`provider:services:${providerUserId}`);
    }
};

/**
 * Freeze or unfreeze a service.
 *
 * The admin page has always had these buttons but the route did not exist, so
 * every click returned 404. Frozen is represented by the DECLINED status, which
 * is what the listing already renders as "Frozen" and what the customer
 * catalogue already excludes by filtering on status ACTIVE.
 */
export const setServiceFrozen = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const freeze = req.body?.freeze !== false;

        const service = await Service.findOneAndUpdate(
            { _id: id, deletedAt: null },
            { status: freeze ? 'DECLINED' : 'ACTIVE' },
            { returnDocument: 'after', runValidators: true }
        );

        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }

        await invalidateServiceCaches(service.providerUserId);
        res.json(service);
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

/**
 * Soft-delete a service.
 *
 * Sets deletedAt rather than removing the document: every query in the codebase
 * already filters on it, and appointments reference the service, so a hard
 * delete would leave existing bookings pointing at nothing.
 *
 * Refuses while the service still has appointments that have not been resolved,
 * so a queue cannot be deleted out from under the customers standing in it.
 */
export const deleteService = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        const service = await Service.findOne({ _id: id, deletedAt: null });
        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }

        const activeAppointments = await Appointment.countDocuments({
            serviceId: service._id,
            status: { $in: ['SCHEDULED', 'WAITING', 'SERVING'] },
        });

        if (activeAppointments > 0) {
            return res.status(409).json({
                message: `This service still has ${activeAppointments} active appointment(s). Freeze it to stop new bookings, then delete once the queue is clear.`,
                activeAppointments,
            });
        }

        service.deletedAt = new Date();
        await service.save();

        await invalidateServiceCaches(service.providerUserId);
        res.json({ message: 'Service deleted', id: String(service._id) });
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
            { returnDocument: 'after', runValidators: true }
        );

        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }

        // Invalidate all service list caches
        await cacheService.invalidateServiceList('services:list:*');

        // Invalidate provider service cache (for /today endpoint performance)
        if (service.providerUserId) {
            await cacheService.del(`provider:services:${service.providerUserId}`);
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
            deletedAt: null,
        };

        const mvpScope = await getCatalogProviderScope();
        if (mvpScope !== null) query.providerUserId = mvpScope;

        if (subCity) query.subCity = subCity;
        if (woreda) query.woreda = woreda;

        const services = await Service.find(query)
            .select('name branch category subCity woreda address area landmark mapUrl deskCount dailyCapacity slotInterval availableDays startTime endTime breakPeriods requireIdVerification acceptedIdTypes')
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
            deletedAt: null,
        };

        const categoryScope = await getCatalogProviderScope();
        if (categoryScope !== null) query.providerUserId = categoryScope;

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
            'BEAUTY_SALON': { icon: '💇', label: 'Hair Salon & Barbers' },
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

/**
 * GET /api/services/areas
 *
 * The sub-cities that actually have something bookable, with a count each.
 *
 * Both clients used to render all eleven Addis sub-cities from a static list,
 * so most choices led to "No services available in this area" — the user commits
 * to a step and is told, afterwards, that it was a dead end. Showing only the
 * areas with services makes the list honest and, while coverage is thin, makes
 * the product look focused rather than empty everywhere.
 *
 * Scoped the same way the service list is: a caller who cannot see a provider's
 * services must not see its area offered either.
 */
export const getServiceAreas = async (req: Request, res: Response) => {
    try {
        const telegramOnly = req.query.telegramOnly === 'true';

        const query: Record<string, unknown> = { status: 'ACTIVE', deletedAt: null };

        const providerScope: ProviderScope = telegramOnly
            ? await getTelegramProviderScope()
            : await getCatalogProviderScope();
        if (providerScope !== null) {
            query.providerUserId = providerScope;
        }

        const rows = await Service.aggregate([
            { $match: query },
            { $group: { _id: '$subCity', count: { $sum: 1 } } },
            { $sort: { _id: 1 } },
        ]);

        const items = rows
            .filter(row => row._id)
            .map(row => ({ subCity: String(row._id), count: row.count as number }));

        res.json({ items });
    } catch (err: any) {
        console.error('[Services] areas failed:', err.message);
        res.status(500).json({ message: 'Failed to load areas' });
    }
};
