import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import Service from '../models/Service.js';
import ProviderSubscription from '../models/ProviderSubscription.js';
import Appointment from '../models/Appointment.js';
import { sendToRole } from '../utils/eventBus.js';
import { sendQueueUpdate } from '../utils/publicQueueBus.js';
import { invalidateProviderCaches } from '../utils/providerQueries.js';
import { invalidateSubscriptionCache } from '../utils/subscriptionLimits.js';
import { getTierPrice, SubscriptionTier } from '../config/subscription.config.js';
import { cacheService } from '../services/cache.service.js';
import { normalizeEthiopianPhone } from '../utils/phoneUtils.js';
import { logAuditAction, validateServiceHours as validateServiceHoursHelper } from '../utils/controllerHelpers.js';

// ============================================================================
// CONSTANTS
// ============================================================================

const DEFAULT_AVAILABLE_DAYS = [1, 2, 3, 4, 5, 6];

const VALID_CATEGORIES = [
    'PASSPORT_IMMIGRATION',
    'TRANSPORT_VEHICLES',
    'CIVIL_REGISTRATION',
    'TAX_REVENUE',
    'MAJOR_HOSPITALS',
    'BUSINESS_TRADE',
    'BANKING_FINANCE',
    'EMBASSY_CONSULAR',
    'LEGAL_NOTARY',
    'LAND_PROPERTY',
    'BEAUTY_SALON',
    'OTHER'
] as const;

const VALID_TIERS: SubscriptionTier[] = ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'];

const PAYOUT_METHODS = ['BANK', 'MOBILE'] as const;

const ETHIOPIAN_PHONE_REGEX = /^(09|07)\d{8}$/;

// Field selections
const PROVIDER_PROFILE_FIELDS = 'firstName fatherName grandfatherName phone email businessName licenseNumber address buildingName providerSubCity providerWoreda payoutMethod payoutAccountName payoutAccountNumber payoutBankName payoutMobileName payoutMobilePhone payoutMobileProvider';
const STAFF_SELECT_FIELDS = 'firstName fatherName grandfatherName phone assignedServiceId assignedServiceIds assignedDeskNumber staffRoleTitle';

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

interface AuthRequest extends Request { user?: any }

const normalizeSlug = (value: string): string => value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '')
    .substring(0, 40);

const buildUniqueSlug = async (base: string): Promise<string> => {
    const seed = normalizeSlug(base) || 'service';
    for (let i = 0; i < 10; i += 1) {
        const suffix = Math.random().toString(36).slice(2, 6);
        const candidate = `${seed}-${suffix}`;
        const exists = await Service.exists({ publicSlug: candidate });
        if (!exists) return candidate;
    }
    return `${seed}-${Date.now().toString(36).slice(-4)}`;
};

// Validation helpers
const validateEthiopianPhone = (phone: string): { valid: boolean; message?: string } => {
    if (!ETHIOPIAN_PHONE_REGEX.test(phone)) {
        return { valid: false, message: 'Phone number must be 10 digits and start with 09 or 07' };
    }
    return { valid: true };
};

const validateLicenseNumber = (licenseNumber: string): { valid: boolean; message?: string } => {
    if (!/^\d{10}$/.test(String(licenseNumber))) {
        return { valid: false, message: 'License number must be exactly 10 digits' };
    }
    return { valid: true };
};

const validateCategory = (category: string): { valid: boolean; message?: string } => {
    if (!VALID_CATEGORIES.includes(category as any)) {
        return { valid: false, message: 'Invalid service category' };
    }
    return { valid: true };
};

const validateTier = (tier: string): { valid: boolean; message?: string } => {
    if (!VALID_TIERS.includes(tier as SubscriptionTier)) {
        return { valid: false, message: 'Invalid tier. Must be STARTER, PROFESSIONAL, or ENTERPRISE' };
    }
    return { valid: true };
};

const validatePayoutMethod = (
    method: string,
    accountName?: string,
    accountNumber?: string,
    mobileName?: string,
    mobilePhone?: string
): { valid: boolean; message?: string } => {
    if (!PAYOUT_METHODS.includes(method as any)) {
        return { valid: false, message: 'Invalid payout method' };
    }

    if (method === 'BANK') {
        if (!accountName || !accountNumber) {
            return { valid: false, message: 'Bank account name and number are required' };
        }
    }

    if (method === 'MOBILE') {
        if (!mobileName || !mobilePhone) {
            return { valid: false, message: 'Mobile payment name and phone are required' };
        }
        const phoneValidation = validateEthiopianPhone(mobilePhone);
        if (!phoneValidation.valid) {
            return { valid: false, message: 'Mobile payment phone must be 10 digits and start with 09 or 07' };
        }
    }

    return { valid: true };
};

// Use validateServiceHoursHelper from controllerHelpers
const validateServiceHours = validateServiceHoursHelper;

const validateDeskNumber = (deskNumber: number, maxDeskCount: number): { valid: boolean; message?: string } => {
    if (!Number.isFinite(deskNumber) || deskNumber < 1 || deskNumber > maxDeskCount) {
        return { valid: false, message: 'Invalid desk assignment' };
    }
    return { valid: true };
};

// Common operations
const getProviderServiceIds = async (providerId: string): Promise<any[]> => {
    const services = await Service.find({ providerUserId: providerId, deletedAt: null }).select('_id').lean();
    return services.map(s => s._id);
};

const invalidateProviderRelatedCaches = async (providerId: string): Promise<void> => {
    await Promise.all([
        invalidateProviderCaches(providerId),
        invalidateSubscriptionCache(providerId),
        cacheService.invalidateServiceList('services:list:*'),
        cacheService.del(`provider:services:${providerId}`)
    ]);
};

const logProviderAudit = async (
    userId: string,
    action: string,
    resource: string,
    resourceId: any,
    details: any,
    req: Request
): Promise<void> => {
    await logAuditAction(req, userId, 'PROVIDER', action, resource, resourceId, details);
};

const sendServiceCreatedNotification = (services: any[]): void => {
    sendToRole('ADMIN', 'provider-service-created', {
        count: services.length,
        services: services.map(service => ({
            _id: service._id,
            name: service.name,
            providerName: service.providerName,
            subCity: service.subCity,
            woreda: service.woreda,
            address: service.address,
            buildingName: service.buildingName,
            providerUserId: service.providerUserId
        }))
    });
};

const getCurrentPeriod = (): string => {
    const now = new Date();
    return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
};

// ============================================================================
// CONTROLLER FUNCTIONS
// ============================================================================

export const registerProvider = async (req: Request, res: Response) => {
    try {
        const {
            firstName, fatherName, grandfatherName, phone, email, password,
            businessName, licenseNumber, category, address, buildingName,
            subCity, woreda, serviceList, deskCount, slotInterval,
            payoutMethod, payoutAccountName, payoutAccountNumber, payoutBankName,
            payoutMobileName, payoutMobilePhone, payoutMobileProvider, tier
        } = req.body;

        const normalizedPhone = normalizeEthiopianPhone(phone);
        const selectedTier = (tier || 'STARTER') as SubscriptionTier;

        // Validations
        const tierValidation = validateTier(selectedTier);
        if (!tierValidation.valid) return res.status(400).json({ message: tierValidation.message });

        const licenseValidation = validateLicenseNumber(licenseNumber);
        if (!licenseValidation.valid) return res.status(400).json({ message: licenseValidation.message });

        const phoneValidation = validateEthiopianPhone(normalizedPhone);
        if (!phoneValidation.valid) return res.status(400).json({ message: phoneValidation.message });

        if (payoutMethod) {
            const payoutValidation = validatePayoutMethod(
                payoutMethod, payoutAccountName, payoutAccountNumber,
                payoutMobileName, payoutMobilePhone
            );
            if (!payoutValidation.valid) return res.status(400).json({ message: payoutValidation.message });
        }

        if (category) {
            const categoryValidation = validateCategory(category);
            if (!categoryValidation.valid) return res.status(400).json({ message: categoryValidation.message });
        }

        // Check existing user
        const existingUser = await User.findOne({ $or: [{ phone: normalizedPhone }, { licenseNumber }] }).lean();
        if (existingUser) {
            if (existingUser.role === 'PROVIDER') {
                if (!existingUser.isActive) {
                    return res.status(400).json({
                        message: 'You have already registered. Your application is pending admin approval. Please wait for notification.'
                    });
                }
                if (existingUser.isFrozen) {
                    return res.status(400).json({
                        message: 'Your registration was declined. Please contact support for more information.'
                    });
                }
                return res.status(400).json({
                    message: 'This phone or license number is already registered. Please use the login page.'
                });
            }
            return res.status(400).json({ message: 'Phone or license number already registered' });
        }

        // Validate service list
        const services = String(serviceList || '')
            .split(',')
            .map(s => s.trim())
            .filter(Boolean);
        if (services.length === 0) {
            return res.status(400).json({ message: 'Service list is required' });
        }

        if (!subCity || !woreda) {
            return res.status(400).json({ message: 'Subcity and woreda are required' });
        }

        // Create provider
        const hashed = await bcrypt.hash(password, 10);
        const provider = await User.create({
            firstName, fatherName, grandfatherName,
            phone: normalizedPhone, email, password: hashed,
            role: 'PROVIDER', businessName, licenseNumber,
            address, buildingName,
            providerSubCity: subCity, providerWoreda: woreda,
            payoutMethod, payoutAccountName, payoutAccountNumber, payoutBankName,
            payoutMobileName, payoutMobilePhone, payoutMobileProvider,
            isActive: false
        });

        // Create services
        const createdPayload = [];
        for (const name of services) {
            const publicSlug = await buildUniqueSlug(`${businessName || 'provider'}-${name}`);
            createdPayload.push({
                name, subCity, woreda,
                providerName: businessName,
                category: category || 'OTHER',
                deskCount: Number(deskCount) || 1,
                slotInterval: Number(slotInterval) || 30,
                status: 'PENDING',
                providerUserId: provider._id,
                address, buildingName, publicSlug
            });
        }
        const created = await Service.insertMany(createdPayload);

        // Notify admins
        sendServiceCreatedNotification(created);

        // Audit log
        await logProviderAudit(
            String(provider._id), 'PROVIDER_REGISTER', 'User', provider._id,
            { businessName, serviceCount: created.length, phone: normalizedPhone, tier: selectedTier },
            req
        );

        // Create subscription
        const currentPeriod = getCurrentPeriod();
        const tierPrice = getTierPrice(selectedTier);
        const existingSubscription = await ProviderSubscription.findOne({
            providerId: provider._id,
            period: currentPeriod
        });

        if (!existingSubscription) {
            try {
                await ProviderSubscription.create({
                    providerId: provider._id,
                    period: currentPeriod,
                    tier: selectedTier,
                    amount: tierPrice,
                    status: 'PENDING',
                    autoRenew: true
                });
            } catch (subError: any) {
                console.error('Subscription creation failed:', subError);
            }
        }

        res.status(201).json({
            providerId: provider._id,
            serviceIds: created.map(s => s._id),
            status: 'PENDING',
            tier: selectedTier
        });
    } catch (error: any) {
        if (error?.code === 11000) {
            return res.status(400).json({ message: 'Phone or license number already registered' });
        }
        res.status(500).json({ message: error.message });
    }
};

export const getMyServices = async (req: AuthRequest, res: Response) => {
    try {
        const services = await Service.find({ providerUserId: req.user.id, deletedAt: null }).lean();
        const needsSlug = services.filter(service => !service.publicSlug);

        if (needsSlug.length > 0) {
            const slugPromises = needsSlug.map(service =>
                buildUniqueSlug(`${service.providerName || 'provider'}-${service.name}`)
            );
            const slugs = await Promise.all(slugPromises);

            const bulkOps = needsSlug.map((service, index) => ({
                updateOne: {
                    filter: { _id: service._id },
                    update: { $set: { publicSlug: slugs[index] } }
                }
            }));

            await Service.bulkWrite(bulkOps);

            needsSlug.forEach((service, index) => {
                service.publicSlug = slugs[index];
            });
        }

        res.json(services);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const getMyProfile = async (req: AuthRequest, res: Response) => {
    try {
        const provider = await User.findById(req.user.id).select(PROVIDER_PROFILE_FIELDS).lean();
        if (!provider) {
            return res.status(404).json({ message: 'Provider not found' });
        }
        res.json(provider);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const updateMyProfile = async (req: AuthRequest, res: Response) => {
    try {
        const {
            email, address, buildingName, subCity, woreda,
            payoutMethod, payoutAccountName, payoutAccountNumber, payoutBankName,
            payoutMobileName, payoutMobilePhone, payoutMobileProvider
        } = req.body;

        if (!subCity || !woreda) {
            return res.status(400).json({ message: 'Subcity and woreda are required' });
        }

        if (payoutMethod) {
            const payoutValidation = validatePayoutMethod(
                payoutMethod, payoutAccountName, payoutAccountNumber,
                payoutMobileName, payoutMobilePhone
            );
            if (!payoutValidation.valid) {
                return res.status(400).json({ message: payoutValidation.message });
            }
        }

        const provider = await User.findByIdAndUpdate(
            req.user.id,
            {
                email, address, buildingName,
                providerSubCity: subCity, providerWoreda: woreda,
                payoutMethod, payoutAccountName, payoutAccountNumber, payoutBankName,
                payoutMobileName, payoutMobilePhone, payoutMobileProvider
            },
            { new: true }
        ).select(PROVIDER_PROFILE_FIELDS);

        if (!provider) {
            return res.status(404).json({ message: 'Provider not found' });
        }

        await Service.updateMany(
            { providerUserId: req.user.id },
            { subCity, woreda }
        );

        res.json(provider);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const createProviderService = async (req: AuthRequest, res: Response) => {
    try {
        const {
            name, category, subCity, woreda, deskCount, slotInterval,
            address, availableDays, startTime, endTime, breakPeriods
        } = req.body;

        const provider = await User.findById(req.user.id).select('businessName providerSubCity providerWoreda').lean();
        if (!provider) {
            return res.status(404).json({ message: 'Provider not found' });
        }

        if (!name) {
            return res.status(400).json({ message: 'Service name is required' });
        }

        if (category) {
            const categoryValidation = validateCategory(category);
            if (!categoryValidation.valid) {
                return res.status(400).json({ message: categoryValidation.message });
            }
        }

        // Handle provider location
        if (!provider.providerSubCity || !provider.providerWoreda) {
            if (subCity && woreda) {
                provider.providerSubCity = subCity;
                provider.providerWoreda = woreda;
                await provider.save();
            } else {
                return res.status(400).json({ message: 'Provider location is required before adding services' });
            }
        }

        // Validate hours
        const finalStartTime = startTime || '08:00';
        const finalEndTime = endTime || '17:00';
        const hoursValidation = validateServiceHours(finalStartTime, finalEndTime);
        if (!hoursValidation.valid) {
            return res.status(400).json({ message: hoursValidation.message });
        }

        // Normalize available days
        const normalizedDays = Array.isArray(availableDays)
            ? availableDays.map((day: any) => Number(day)).filter((day: number) => Number.isFinite(day) && day >= 0 && day <= 6)
            : [];
        const finalDays = normalizedDays.length > 0 ? normalizedDays : DEFAULT_AVAILABLE_DAYS;

        const publicSlug = await buildUniqueSlug(`${provider.businessName || 'provider'}-${name}`);

        const service = await Service.create({
            name,
            category: category || 'OTHER',
            subCity: provider.providerSubCity,
            woreda: provider.providerWoreda,
            providerName: provider.businessName,
            deskCount: Number(deskCount) || 1,
            slotInterval: Number(slotInterval) || 30,
            status: 'PENDING',
            providerUserId: req.user.id,
            address, publicSlug,
            availableDays: finalDays,
            startTime: finalStartTime,
            endTime: finalEndTime,
            breakPeriods: Array.isArray(breakPeriods) ? breakPeriods : []
        });

        sendServiceCreatedNotification([service]);

        await logProviderAudit(
            req.user.id, 'SERVICE_CREATE', 'Service', service._id,
            { name, subCity: service.subCity, woreda: service.woreda },
            req
        );

        await invalidateProviderRelatedCaches(req.user.id);

        res.status(201).json(service);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const updateProviderService = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const service = await Service.findOne({ _id: id, providerUserId: req.user.id, deletedAt: null });
        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }

        const {
            name, subCity, woreda, deskCount, slotInterval,
            address, availableDays, startTime, endTime, breakPeriods
        } = req.body;

        if (name) service.name = name;
        if (address !== undefined) service.address = address;

        // Update location
        const provider = await User.findById(req.user.id).select('providerSubCity providerWoreda');
        if (provider?.providerSubCity && provider?.providerWoreda) {
            service.subCity = provider.providerSubCity;
            service.woreda = provider.providerWoreda;
        } else {
            if (subCity) service.subCity = subCity;
            if (woreda) service.woreda = woreda;
        }

        // Update desk count
        if (deskCount) {
            const count = Number(deskCount);
            if (!Number.isFinite(count) || count < 1) {
                return res.status(400).json({ message: 'Invalid desk count' });
            }
            service.deskCount = count;
        }

        // Update slot interval
        if (slotInterval) {
            const interval = Number(slotInterval);
            if (!Number.isFinite(interval) || interval < 5) {
                return res.status(400).json({ message: 'Invalid time gap' });
            }
            service.slotInterval = interval;
        }

        // Update available days
        if (Array.isArray(availableDays)) {
            const normalizedDays = availableDays
                .map((day: any) => Number(day))
                .filter((day: number) => Number.isFinite(day) && day >= 0 && day <= 6);
            service.availableDays = normalizedDays.length > 0 ? normalizedDays : DEFAULT_AVAILABLE_DAYS;
        }

        // Update service hours
        if (startTime || endTime) {
            const nextStart = startTime || service.startTime || '08:00';
            const nextEnd = endTime || service.endTime || '17:00';
            const hoursValidation = validateServiceHours(nextStart, nextEnd);
            if (!hoursValidation.valid) {
                return res.status(400).json({ message: hoursValidation.message });
            }
            service.startTime = nextStart;
            service.endTime = nextEnd;
        }

        // Update break periods
        if (Array.isArray(breakPeriods)) {
            service.breakPeriods = breakPeriods;
        }

        await service.save();

        await logProviderAudit(
            req.user.id, 'SERVICE_UPDATE', 'Service', service._id,
            { name: service.name, changes: { name, subCity, woreda, deskCount, slotInterval } },
            req
        );

        // Invalidate caches to prevent stale data
        await invalidateProviderRelatedCaches(req.user.id);

        res.json(service);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const deleteProviderService = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const service = await Service.findOne({ _id: id, providerUserId: req.user.id, deletedAt: null });
        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }

        // Check for future bookings
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const todayString = today.toISOString().split('T')[0];

        const futureBookingsCount = await Appointment.countDocuments({
            serviceId: service._id,
            appointmentDate: { $gte: todayString },
            status: { $in: ['WAITING', 'SERVING'] }
        });

        if (futureBookingsCount > 0) {
            return res.status(400).json({
                message: `Cannot delete service with ${futureBookingsCount} active booking(s) scheduled for today or future dates. Please cancel all future appointments first or contact customers to reschedule.`,
                activeBookings: futureBookingsCount
            });
        }

        // Update staff members
        const staffMembers = await User.find({
            role: 'STAFF',
            deletedAt: null,
            $or: [
                { assignedServiceId: service._id },
                { assignedServiceIds: service._id }
            ]
        }).select('_id assignedServiceId assignedServiceIds assignedDeskNumber');

        await User.updateMany(
            { _id: { $in: staffMembers.map(s => s._id) } },
            { $pull: { assignedServiceIds: service._id } }
        );

        const staffToUpdate: any[] = [];

        for (const member of staffMembers) {
            const serviceIds = Array.isArray(member.assignedServiceIds) && member.assignedServiceIds.length > 0
                ? member.assignedServiceIds
                : (member.assignedServiceId ? [member.assignedServiceId] : []);
            const remaining = serviceIds.filter(id => String(id) !== String(service._id));

            if (remaining.length === 0) {
                staffToUpdate.push({
                    updateOne: {
                        filter: { _id: member._id },
                        update: {
                            $unset: {
                                assignedServiceId: '',
                                assignedSubCity: '',
                                assignedWoreda: '',
                                assignedDeskNumber: ''
                            },
                            $set: { assignedServiceIds: [] }
                        }
                    }
                });
            } else {
                const primaryService = await Service.findById(remaining[0]).select('subCity woreda deskCount');
                if (primaryService) {
                    const update: any = {
                        assignedServiceId: remaining[0],
                        assignedSubCity: primaryService.subCity,
                        assignedWoreda: primaryService.woreda
                    };

                    if (member.assignedDeskNumber) {
                        const servicesForDesk = await Service.find({ _id: { $in: remaining } }).select('deskCount');
                        const maxDeskCount = servicesForDesk.reduce((max, current) => Math.max(max, current.deskCount || 1), 1);
                        if (member.assignedDeskNumber > maxDeskCount) {
                            update.assignedDeskNumber = null;
                        }
                    }

                    staffToUpdate.push({
                        updateOne: {
                            filter: { _id: member._id },
                            update: { $set: update }
                        }
                    });
                }
            }
        }

        if (staffToUpdate.length > 0) {
            await User.bulkWrite(staffToUpdate);
        }

        await logProviderAudit(
            req.user.id, 'SERVICE_DELETE', 'Service', service._id,
            { name: service.name, subCity: service.subCity, woreda: service.woreda },
            req
        );

        // Soft delete
        service.deletedAt = new Date();
        service.deletedBy = req.user.id;
        service.status = 'PENDING';
        await service.save();

        await invalidateProviderCaches(req.user.id);
        await invalidateSubscriptionCache(req.user.id);
        sendQueueUpdate(String(service._id));

        res.json({ success: true });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const deleteProviderAccount = async (req: AuthRequest, res: Response) => {
    try {
        const services = await Service.find({ providerUserId: req.user.id, deletedAt: null }).select('_id').lean();

        if (services.length > 0) {
            const pending = await ProviderSubscription.countDocuments({
                status: 'PENDING',
                serviceId: { $in: services.map(s => s._id) }
            });

            if (pending > 0) {
                return res.status(400).json({
                    message: 'Cannot delete account. You have pending subscription invoices that must be settled first.'
                });
            }

            return res.status(400).json({
                message: 'Cannot delete account. Please remove all services before deleting your account.'
            });
        }

        await User.deleteOne({ _id: req.user.id, role: 'PROVIDER' });
        res.json({ success: true });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const getMyStaff = async (req: AuthRequest, res: Response) => {
    try {
        const serviceIds = await getProviderServiceIds(req.user.id);
        const staff = await User.find({
            role: 'STAFF',
            $or: [
                { assignedServiceId: { $in: serviceIds } },
                { assignedServiceIds: { $in: serviceIds } }
            ]
        })
            .populate('assignedServiceId', 'name subCity woreda')
            .populate('assignedServiceIds', 'name subCity woreda')
            .select(STAFF_SELECT_FIELDS)
            .lean();
        res.json(staff);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const registerProviderStaff = async (req: AuthRequest, res: Response) => {
    try {
        const {
            firstName, fatherName, grandfatherName, phone, password,
            serviceId, serviceIds, deskNumber, roleTitle
        } = req.body;

        const requestedServiceIds = Array.isArray(serviceIds)
            ? serviceIds
            : (serviceId ? [serviceId] : []);

        if (requestedServiceIds.length === 0) {
            return res.status(400).json({ message: 'Service assignment is required for staff' });
        }

        const phoneValidation = validateEthiopianPhone(phone);
        if (!phoneValidation.valid) {
            return res.status(400).json({ message: phoneValidation.message });
        }

        const services = await Service.find({
            _id: { $in: requestedServiceIds },
            providerUserId: req.user.id,
            deletedAt: null
        }).lean();

        if (services.length !== requestedServiceIds.length) {
            return res.status(404).json({ message: 'Service not found' });
        }

        const existingUser = await User.findOne({ phone }).lean();
        if (existingUser) {
            return res.status(400).json({ message: 'Phone already registered' });
        }

        if (deskNumber) {
            const maxDeskCount = services.reduce((max, service) => Math.max(max, service.deskCount || 1), 1);
            const deskValidation = validateDeskNumber(Number(deskNumber), maxDeskCount);
            if (!deskValidation.valid) {
                return res.status(400).json({ message: deskValidation.message });
            }
        }

        const primaryService = services[0];
        const hashed = await bcrypt.hash(password, 10);
        const user = await User.create({
            firstName, fatherName, grandfatherName,
            phone, password: hashed, role: 'STAFF',
            assignedServiceId: primaryService._id,
            assignedServiceIds: services.map(service => service._id),
            assignedSubCity: primaryService.subCity,
            assignedWoreda: primaryService.woreda,
            assignedDeskNumber: deskNumber ? Number(deskNumber) : undefined,
            staffRoleTitle: roleTitle
        });

        await logProviderAudit(
            req.user.id, 'STAFF_CREATE', 'User', user._id,
            { staffName: `${firstName} ${fatherName}`, phone, serviceIds: requestedServiceIds },
            req
        );

        await invalidateProviderCaches(req.user.id);

        res.status(201).json({
            id: user._id,
            firstName: user.firstName,
            role: user.role
        });
    } catch (error: any) {
        if (error?.code === 11000) {
            return res.status(400).json({ message: 'Phone or FIN already registered' });
        }
        res.status(500).json({ message: error.message });
    }
};

export const deleteProviderStaff = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const serviceIds = await getProviderServiceIds(req.user.id);

        const staff = await User.findOne({
            _id: id,
            role: 'STAFF',
            $or: [
                { assignedServiceId: { $in: serviceIds } },
                { assignedServiceIds: { $in: serviceIds } }
            ]
        });

        if (!staff) {
            return res.status(404).json({ message: 'Staff not found' });
        }

        await logProviderAudit(
            req.user.id, 'STAFF_DELETE', 'User', staff._id,
            { staffName: `${staff.firstName} ${staff.fatherName}`, phone: staff.phone },
            req
        );

        await User.deleteOne({ _id: staff._id });
        await invalidateProviderCaches(req.user.id);

        res.json({ success: true });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const updateProviderStaff = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const {
            firstName, fatherName, grandfatherName, phone, password,
            serviceId, serviceIds, deskNumber, roleTitle
        } = req.body;

        const providerServices = await Service.find({
            providerUserId: req.user.id,
            deletedAt: null
        }).select('_id deskCount subCity woreda');

        const providerServiceIds = providerServices.map(service => service._id);

        const staff = await User.findOne({
            _id: id,
            role: 'STAFF',
            $or: [
                { assignedServiceId: { $in: providerServiceIds } },
                { assignedServiceIds: { $in: providerServiceIds } }
            ]
        });

        if (!staff) {
            return res.status(404).json({ message: 'Staff not found' });
        }

        // Update phone
        if (phone && phone !== staff.phone) {
            const phoneValidation = validateEthiopianPhone(phone);
            if (!phoneValidation.valid) {
                return res.status(400).json({ message: phoneValidation.message });
            }
            const existing = await User.findOne({ phone });
            if (existing) {
                return res.status(400).json({ message: 'Phone already registered' });
            }
            staff.phone = phone;
        }

        // Update basic fields
        if (firstName) staff.firstName = firstName;
        if (fatherName) staff.fatherName = fatherName;
        if (grandfatherName) staff.grandfatherName = grandfatherName;
        if (roleTitle !== undefined) staff.staffRoleTitle = roleTitle;
        if (password) {
            staff.password = await bcrypt.hash(password, 10);
        }

        // Get active service IDs
        let activeServiceIds = Array.isArray(staff.assignedServiceIds) && staff.assignedServiceIds.length > 0
            ? staff.assignedServiceIds
            : (staff.assignedServiceId ? [staff.assignedServiceId] : []);

        // Update service assignment
        const requestedServiceIds = Array.isArray(serviceIds)
            ? serviceIds
            : (serviceId ? [serviceId] : []);

        if (requestedServiceIds.length > 0) {
            const services = await Service.find({
                _id: { $in: requestedServiceIds },
                providerUserId: req.user.id
            });
            if (services.length !== requestedServiceIds.length) {
                return res.status(404).json({ message: 'Service not found' });
            }
            const primaryService = services[0];
            staff.assignedServiceId = primaryService._id;
            staff.assignedServiceIds = services.map(service => service._id);
            staff.assignedSubCity = primaryService.subCity;
            staff.assignedWoreda = primaryService.woreda;
            activeServiceIds = staff.assignedServiceIds;
        }

        // Update desk number
        if (deskNumber) {
            const servicesForDesk = await Service.find({ _id: { $in: activeServiceIds } }).select('deskCount');
            const maxDeskCount = servicesForDesk.reduce((max, service) => Math.max(max, service.deskCount || 1), 1);
            const deskValidation = validateDeskNumber(Number(deskNumber), maxDeskCount);
            if (!deskValidation.valid) {
                return res.status(400).json({ message: deskValidation.message });
            }
            staff.assignedDeskNumber = Number(deskNumber);
        } else if (requestedServiceIds.length > 0 && staff.assignedDeskNumber) {
            const servicesForDesk = await Service.find({ _id: { $in: activeServiceIds } }).select('deskCount');
            const maxDeskCount = servicesForDesk.reduce((max, service) => Math.max(max, service.deskCount || 1), 1);
            if (staff.assignedDeskNumber > maxDeskCount) {
                staff.assignedDeskNumber = undefined;
            }
        }

        await staff.save();

        await logProviderAudit(
            req.user.id, 'STAFF_UPDATE', 'User', staff._id,
            {
                staffName: `${staff.firstName} ${staff.fatherName}`,
                changes: { firstName, fatherName, phone, serviceIds: requestedServiceIds, deskNumber }
            },
            req
        );

        const updated = await User.findById(staff._id)
            .populate('assignedServiceId', 'name subCity woreda')
            .populate('assignedServiceIds', 'name subCity woreda')
            .select(STAFF_SELECT_FIELDS);

        res.json(updated);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};
