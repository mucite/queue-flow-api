import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { generateTempPassword } from '../utils/tempPassword.js';
import User from '../models/User.js';
import Service from '../models/Service.js';
import { CATEGORY_VALUES, cleanDeskLabels, type ServiceCategory } from '../config/categories.js';
import { buildUniqueSlug } from '../utils/slug.js';
import Appointment from '../models/Appointment.js';
import { sendToRole } from '../utils/eventBus.js';
import { sendQueueUpdate } from '../utils/publicQueueBus.js';
import { invalidateProviderCaches } from '../utils/providerQueries.js';
import { cacheService } from '../services/cache.service.js';
import { normalizeEthiopianPhone } from '../utils/phoneUtils.js';
import { notifyProviderApplicationReceived } from '../services/providerNotification.service.js';
import { notifyOwner, ADMIN_URL } from '../services/ownerMail.service.js';
import { logAuditAction, validateServiceHours as validateServiceHoursHelper } from '../utils/controllerHelpers.js';

// ============================================================================
// CONSTANTS
// ============================================================================

const DEFAULT_AVAILABLE_DAYS = [1, 2, 3, 4, 5, 6];

const ETHIOPIAN_PHONE_REGEX = /^(09|07)\d{8}$/;

// Field selections
const PROVIDER_PROFILE_FIELDS = 'firstName fatherName grandfatherName phone email businessName licenseNumber address buildingName providerSubCity providerWoreda telegramChatId telegramLinkedAt';
const STAFF_SELECT_FIELDS = 'firstName fatherName grandfatherName phone assignedServiceId assignedServiceIds assignedDeskNumber staffRoleTitle';

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

interface AuthRequest extends Request { user?: any }

// Validation helpers
const validateEthiopianPhone = (phone: string): { valid: boolean; message?: string } => {
    if (!ETHIOPIAN_PHONE_REGEX.test(phone)) {
        return { valid: false, message: 'Phone number must be 10 digits and start with 09 or 07' };
    }
    return { valid: true };
};

const validateLicenseNumber = (licenseNumber: string): { valid: boolean; message?: string } => {
    if (!/^\d{10}$/.test(String(licenseNumber))) {
        return { valid: false, message: 'TIN must be exactly 10 digits' };
    }
    return { valid: true };
};

const validateCategory = (category: string): { valid: boolean; message?: string } => {
    if (!CATEGORY_VALUES.includes(category as ServiceCategory)) {
        return { valid: false, message: 'Invalid service category' };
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

// ============================================================================
// CONTROLLER FUNCTIONS
// ============================================================================

export const registerProvider = async (req: Request, res: Response) => {
    try {
        const {
            firstName, fatherName, grandfatherName, phone, email, password,
            businessName, licenseNumber, category, address, buildingName,
            subCity, woreda, serviceList, deskCount, slotInterval, preferredTier,
            preferredLanguage,
        } = req.body;
        const validTier = ['STARTER', 'GROWTH', 'PRO'].includes(preferredTier) ? preferredTier : undefined;
        // The language they filled the form in — the pending and decision notices use it
        const validLanguage = ['am', 'en'].includes(preferredLanguage) ? preferredLanguage : undefined;

        const normalizedPhone = normalizeEthiopianPhone(phone);

        const licenseValidation = validateLicenseNumber(licenseNumber);
        if (!licenseValidation.valid) return res.status(400).json({ message: licenseValidation.message });

        const phoneValidation = validateEthiopianPhone(normalizedPhone);
        if (!phoneValidation.valid) return res.status(400).json({ message: phoneValidation.message });

        if (category) {
            const categoryValidation = validateCategory(category);
            if (!categoryValidation.valid) return res.status(400).json({ message: categoryValidation.message });
        }

        // Check existing user. Look the phone and the TIN up separately so the
        // message can name the one that is taken — they may belong to two users.
        const [phoneOwner, tinOwner] = await Promise.all([
            User.findOne({ phone: normalizedPhone }).lean(),
            User.findOne({ licenseNumber }).lean(),
        ]);
        const existingUser = phoneOwner || tinOwner;
        if (existingUser) {
            if (existingUser.role === 'PROVIDER') {
                // Frozen first: a declined applicant is also inactive, and would
                // otherwise be told they are still pending.
                if (existingUser.isFrozen) {
                    return res.status(400).json({
                        message: 'Your registration was declined. Please contact support for more information.'
                    });
                }
                if (!existingUser.isActive) {
                    return res.status(400).json({
                        message: 'You have already registered. Your application is pending admin approval. Please wait for notification.'
                    });
                }
            }
            const taken = phoneOwner && tinOwner
                ? 'This phone number and TIN are already registered.'
                : phoneOwner
                    ? 'This phone number is already registered.'
                    : 'This TIN is already registered.';
            const suffix = existingUser.role === 'PROVIDER' ? ' Please use the login page.' : '';
            return res.status(400).json({
                message: taken + suffix,
                fields: [phoneOwner && 'phone', tinOwner && 'licenseNumber'].filter(Boolean),
            });
        }

        if (!businessName || !String(businessName).trim()) {
            return res.status(400).json({ message: 'Business name is required' });
        }

        // The sign-up form keeps the service list optional: a business that
        // leaves it blank starts with one service under its own name, which it
        // renames or splits from the dashboard once approved.
        const services = String(serviceList || '')
            .split(',')
            .map(s => s.trim())
            .filter(Boolean);
        if (services.length === 0) services.push(String(businessName).trim());

        // Woreda is asked for later on the profile screen, not at sign-up;
        // service search only filters on it when a woreda is given.
        if (!subCity) {
            return res.status(400).json({ message: 'Subcity is required' });
        }

        // Validate password for provider (business user): minimum 6 characters with at least one letter and one number
        if (!password || password.length < 6) {
            return res.status(400).json({ message: 'Password must be at least 6 characters' });
        }
        if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
            return res.status(400).json({ message: 'Password must contain at least one letter and one number' });
        }

        // Create provider
        const hashed = await bcrypt.hash(password, 10);
        const provider = await User.create({
            firstName, fatherName, grandfatherName,
            phone: normalizedPhone, email, password: hashed,
            role: 'PROVIDER', businessName, licenseNumber,
            address, buildingName,
            providerSubCity: subCity, providerWoreda: woreda,
            isActive: false,
            ...(validTier && { preferredTier: validTier }),
            ...(validLanguage && { preferredLanguage: validLanguage }),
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

        // Tell the applicant it arrived and is pending. Fire-and-forget: an SMS
        // outage must not fail a registration that is already saved.
        void notifyProviderApplicationReceived(provider._id)
            .then(r => { if (!r.delivered) console.warn(`[provider-pending] not delivered to ${provider._id}: ${r.error}`); })
            .catch(err => console.error('[provider-pending] notify failed:', err));

        const name = String(businessName).trim();
        void notifyOwner({
            subject: `New provider: ${name}`,
            title: 'New provider signed up',
            intro: `${name} registered and is waiting for your approval.`,
            rows: [
                ['Business', name],
                ['Owner', [firstName, fatherName].filter(Boolean).join(' ') || '-'],
                ['Phone', normalizedPhone],
                ...(email ? [['Email', String(email)] as [string, string]] : []),
                ['Category', category || 'OTHER'],
                ['Sub-city', String(subCity)],
                ['Services', services.join(', ')],
                ...(validTier ? [['Wants plan', validTier] as [string, string]] : []),
            ],
            action: { label: 'Review application', url: `${ADMIN_URL}/providers` },
        });

        // Audit log
        await logProviderAudit(
            String(provider._id), 'PROVIDER_REGISTER', 'User', provider._id,
            { businessName, serviceCount: created.length, phone: normalizedPhone },
            req
        );

        return res.status(201).json({
            message: 'Registration received and pending admin approval. We will notify you by SMS or Telegram once it is reviewed.',
            providerId: provider._id
        });
    } catch (error: any) {
        // Two sign-ups racing past the lookup above land on the unique index
        if (error?.code === 11000) {
            const key = Object.keys(error.keyPattern || error.keyValue || {})[0];
            const label = key === 'phone' ? 'phone number' : key === 'licenseNumber' ? 'TIN' : 'value';
            return res.status(400).json({ message: `This ${label} is already registered.` });
        }
        console.error('Provider registration error:', error);
        return res.status(500).json({
            message: error.message || 'Registration failed'
        });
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
        const { email, address, buildingName, subCity, woreda } = req.body;

        if (!subCity || !woreda) {
            return res.status(400).json({ message: 'Subcity and woreda are required' });
        }

        const provider = await User.findByIdAndUpdate(
            req.user.id,
            {
                email, address, buildingName,
                providerSubCity: subCity, providerWoreda: woreda,
            },
            { returnDocument: 'after' }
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
            name, category, subCity, woreda, branch, deskCount, deskLabels, slotInterval,
            walkInBookingEnabled, onlineBookingEnabled, maxWalkInsPerDay, maxOnlinePerDay, address, area, landmark, mapUrl,
            availableDays, startTime, endTime, breakPeriods,
            requireIdVerification, acceptedIdTypes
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
            subCity: (typeof subCity === 'string' && subCity.trim()) || provider.providerSubCity,
            woreda: (typeof woreda === 'string' && woreda.trim()) || provider.providerWoreda,
            providerName: provider.businessName,
            deskCount: Number(deskCount) || 1,
            deskLabels: cleanDeskLabels(deskLabels, Number(deskCount) || 1),
            slotInterval: Number(slotInterval) || 30,
            status: 'PENDING',
            providerUserId: req.user.id,
            address, publicSlug,
            ...(typeof branch === 'string' && branch.trim() && { branch: branch.trim() }),
            ...(typeof area === 'string' && area.trim() && { area: area.trim() }),
            ...(typeof landmark === 'string' && landmark.trim() && { landmark: landmark.trim() }),
            ...(typeof mapUrl === 'string' && mapUrl.trim() && { mapUrl: mapUrl.trim() }),
            availableDays: finalDays,
            startTime: finalStartTime,
            endTime: finalEndTime,
            breakPeriods: Array.isArray(breakPeriods) ? breakPeriods : [],
            walkInBookingEnabled: walkInBookingEnabled === undefined ? true : Boolean(walkInBookingEnabled),
            onlineBookingEnabled: onlineBookingEnabled === undefined ? true : Boolean(onlineBookingEnabled),
            ...(maxWalkInsPerDay != null && maxWalkInsPerDay !== '' && { maxWalkInsPerDay: Number(maxWalkInsPerDay) }),
            ...(maxOnlinePerDay != null && maxOnlinePerDay !== '' && Number(maxOnlinePerDay) >= 0 && { maxOnlinePerDay: Number(maxOnlinePerDay) }),
            requireIdVerification: Boolean(requireIdVerification),
            acceptedIdTypes: (requireIdVerification && Array.isArray(acceptedIdTypes))
                ? acceptedIdTypes.filter((t: string) => ['FAYDA', 'KEBELE', 'PASSPORT', 'DRIVER_LICENSE'].includes(t))
                : (requireIdVerification ? ['FAYDA', 'KEBELE'] : [])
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
            name, subCity, woreda, branch, deskCount, deskLabels, slotInterval,
            walkInBookingEnabled, onlineBookingEnabled, maxWalkInsPerDay, maxOnlinePerDay, address, area, landmark, mapUrl,
            availableDays, startTime, endTime, breakPeriods,
            requireIdVerification, acceptedIdTypes, embedAllowedOrigins
        } = req.body;

        if (name) service.name = name;
        if (address !== undefined) service.address = address;
        if (area !== undefined) service.area = typeof area === 'string' ? area.trim() : area;
        if (landmark !== undefined) service.landmark = typeof landmark === 'string' ? landmark.trim() : landmark;
        if (mapUrl !== undefined) service.mapUrl = typeof mapUrl === 'string' ? mapUrl.trim() : mapUrl;
        if (branch !== undefined) service.branch = typeof branch === 'string' ? branch.trim() || undefined : branch;

        if (typeof subCity === 'string' && subCity.trim()) service.subCity = subCity.trim();
        if (typeof woreda === 'string' && woreda.trim()) service.woreda = woreda.trim();

        // Sites allowed to frame this service's booking widget. Stored values
        // end up inside a CSP frame-ancestors directive, so only a bare
        // scheme+host is accepted: a value carrying a space or a semicolon
        // could otherwise terminate the directive and append another one.
        // Rejected outright rather than silently dropped, so a provider who
        // mistypes a domain is told instead of wondering why it never worked.
        if (embedAllowedOrigins !== undefined) {
            if (!Array.isArray(embedAllowedOrigins)) {
                return res.status(400).json({ message: 'Allowed websites must be a list' });
            }
            if (embedAllowedOrigins.length > 20) {
                return res.status(400).json({ message: 'At most 20 websites can be allowed' });
            }
            const normalized: string[] = [];
            for (const raw of embedAllowedOrigins) {
                const origin = String(raw ?? '').trim().toLowerCase().replace(/\/+$/, '');
                if (!origin) continue;
                if (!/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/.test(origin)) {
                    return res.status(400).json({
                        message: `"${String(raw).slice(0, 60)}" is not a valid website address. Use the form https://example.com, with no path.`
                    });
                }
                if (!normalized.includes(origin)) normalized.push(origin);
            }
            service.embedAllowedOrigins = normalized;
        }

        // Update desk count
        if (deskCount) {
            const count = Number(deskCount);
            if (!Number.isFinite(count) || count < 1) {
                return res.status(400).json({ message: 'Invalid desk count' });
            }
            service.deskCount = count;
        }
        // Room or chair names follow the desk count: extra ones go with the desks
        if (deskLabels !== undefined || deskCount) {
            service.deskLabels = cleanDeskLabels(deskLabels ?? service.deskLabels, service.deskCount || 1);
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

        if (walkInBookingEnabled !== undefined) {
            service.walkInBookingEnabled = Boolean(walkInBookingEnabled);
        }
        if (onlineBookingEnabled !== undefined) {
            service.onlineBookingEnabled = Boolean(onlineBookingEnabled);
        }

        // Update walk-in daily cap (empty string or null = remove cap)
        if (maxWalkInsPerDay !== undefined) {
            if (maxWalkInsPerDay === '' || maxWalkInsPerDay === null) {
                service.maxWalkInsPerDay = undefined;
            } else {
                const cap = Number(maxWalkInsPerDay);
                if (Number.isFinite(cap) && cap >= 0) service.maxWalkInsPerDay = cap;
            }
        }

        // Online booking daily cap (empty string or null = no cap)
        if (maxOnlinePerDay !== undefined) {
            if (maxOnlinePerDay === '' || maxOnlinePerDay === null) {
                service.maxOnlinePerDay = undefined;
            } else {
                const cap = Number(maxOnlinePerDay);
                if (Number.isFinite(cap) && cap >= 0) service.maxOnlinePerDay = cap;
            }
        }

        // Update ID verification settings
        if (requireIdVerification !== undefined) {
            service.requireIdVerification = Boolean(requireIdVerification);
            if (!service.requireIdVerification) {
                service.acceptedIdTypes = [];
            } else if (Array.isArray(acceptedIdTypes)) {
                const valid = acceptedIdTypes.filter((t: string) => ['FAYDA', 'KEBELE', 'PASSPORT', 'DRIVER_LICENSE'].includes(t));
                service.acceptedIdTypes = (valid.length > 0 ? valid : ['FAYDA', 'KEBELE']) as any;
            } else if (!service.acceptedIdTypes || service.acceptedIdTypes.length === 0) {
                service.acceptedIdTypes = ['FAYDA', 'KEBELE'] as any;
            }
        }

        await service.save();

        await logProviderAudit(
            req.user.id, 'SERVICE_UPDATE', 'Service', service._id,
            { name: service.name, changes: { name, subCity, woreda, deskCount, deskLabels, slotInterval } },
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
            status: { $in: ['WAITING', 'SERVING', 'SCHEDULED'] }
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

        // Collect all remaining service IDs across all staff members, then bulk-fetch in one query
        const allRemainingIds = new Set<string>();
        const staffRemainingMap = new Map<string, any[]>();
        for (const member of staffMembers) {
            const memberServiceIds = Array.isArray(member.assignedServiceIds) && member.assignedServiceIds.length > 0
                ? member.assignedServiceIds
                : (member.assignedServiceId ? [member.assignedServiceId] : []);
            const remaining = memberServiceIds.filter((id: any) => String(id) !== String(service._id));
            staffRemainingMap.set(String(member._id), remaining);
            remaining.forEach((id: any) => allRemainingIds.add(String(id)));
        }

        // Single bulk fetch instead of per-staff Service queries
        const remainingServicesMap = new Map<string, any>();
        if (allRemainingIds.size > 0) {
            const remainingServices = await Service.find({ _id: { $in: [...allRemainingIds] } }).select('subCity woreda deskCount').lean();
            remainingServices.forEach(s => remainingServicesMap.set(String(s._id), s));
        }

        for (const member of staffMembers) {
            const remaining = staffRemainingMap.get(String(member._id)) || [];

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
                const primaryService = remainingServicesMap.get(String(remaining[0]));
                if (primaryService) {
                    const update: any = {
                        assignedServiceId: remaining[0],
                        assignedSubCity: primaryService.subCity,
                        assignedWoreda: primaryService.woreda
                    };

                    if (member.assignedDeskNumber) {
                        const maxDeskCount = remaining.reduce((max: number, id: any) => {
                            const svc = remainingServicesMap.get(String(id));
                            return Math.max(max, svc?.deskCount || 1);
                        }, 1);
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
            deletedAt: null,
            $or: [
                { assignedServiceId: { $in: serviceIds } },
                { assignedServiceIds: { $in: serviceIds } }
            ]
        })
            .populate('assignedServiceId', 'name subCity woreda')
            .populate('assignedServiceIds', 'name subCity woreda category')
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
            firstName, fatherName, grandfatherName, phone,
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
        // The provider does not choose this. A password they invent tends to be
        // shared across the whole counter and never changed; issuing one instead
        // means it is random, handed over once, and replaced by the staff member
        // at first sign-in.
        const tempPassword = generateTempPassword();
        const hashed = await bcrypt.hash(tempPassword, 10);
        const user = await User.create({
            firstName, fatherName, grandfatherName,
            phone, password: hashed, role: 'STAFF',
            mustChangePassword: true,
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

        // Returned once, on creation only. It is not stored in the clear and
        // cannot be read back later — a provider who loses it resets instead.
        res.status(201).json({
            id: user._id,
            firstName: user.firstName,
            role: user.role,
            tempPassword,
        });
    } catch (error: any) {
        if (error?.code === 11000) {
            return res.status(400).json({ message: 'Phone already registered' });
        }
        res.status(500).json({ message: error.message });
    }
};

/**
 * Issue a fresh temporary password for a staff member.
 *
 * For the ordinary case of a staff member forgetting the password their
 * provider gave them. Like creation it returns the new password once and forces
 * a change at next sign-in, so the provider never holds a lasting credential
 * for someone else's account.
 */
export const resetProviderStaffPassword = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const serviceIds = await getProviderServiceIds(req.user.id);

        const staff = await User.findOne({
            _id: id,
            role: 'STAFF',
            $or: [
                { assignedServiceId: { $in: serviceIds } },
                { assignedServiceIds: { $in: serviceIds } },
            ],
        });
        if (!staff) return res.status(404).json({ message: 'Staff member not found' });

        const tempPassword = generateTempPassword();
        staff.password = await bcrypt.hash(tempPassword, 10);
        staff.mustChangePassword = true;
        await staff.save();

        await logProviderAudit(
            req.user.id, 'STAFF_UPDATE', 'User', staff._id,
            { staffName: `${staff.firstName} ${staff.fatherName}`, passwordReset: true },
            req
        );

        res.json({ id: staff._id, tempPassword });
    } catch (error: any) {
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
        // Passwords are not set for staff by hand any more — use the reset
        // endpoint, which issues a temporary one and forces a change.
        if (password) {
            return res.status(400).json({
                message: 'Use the password reset action instead of setting a staff password directly.',
            });
        }

        // Get active service IDs
        let activeServiceIds = Array.isArray(staff.assignedServiceIds) && staff.assignedServiceIds.length > 0
            ? staff.assignedServiceIds
            : (staff.assignedServiceId ? [staff.assignedServiceId] : []);

        // Update service assignment
        const requestedServiceIds = Array.isArray(serviceIds)
            ? serviceIds
            : (serviceId ? [serviceId] : []);

        let assignedServices: any[] = [];
        if (requestedServiceIds.length > 0) {
            assignedServices = await Service.find({
                _id: { $in: requestedServiceIds },
                providerUserId: req.user.id
            });
            if (assignedServices.length !== requestedServiceIds.length) {
                return res.status(404).json({ message: 'Service not found' });
            }
            const primaryService = assignedServices[0];
            staff.assignedServiceId = primaryService._id;
            staff.assignedServiceIds = assignedServices.map(service => service._id);
            staff.assignedSubCity = primaryService.subCity;
            staff.assignedWoreda = primaryService.woreda;
            activeServiceIds = staff.assignedServiceIds;
        }

        // Update desk number — reuse already-fetched services when possible.
        // null or '' clears it: the staff member then picks a room per call.
        if (deskNumber === null || deskNumber === '') {
            staff.assignedDeskNumber = undefined;
        } else if (deskNumber) {
            const servicesForDesk = assignedServices.length > 0
                ? assignedServices
                : await Service.find({ _id: { $in: activeServiceIds } }).select('deskCount');
            const maxDeskCount = servicesForDesk.reduce((max: number, service: any) => Math.max(max, service.deskCount || 1), 1);
            const deskValidation = validateDeskNumber(Number(deskNumber), maxDeskCount);
            if (!deskValidation.valid) {
                return res.status(400).json({ message: deskValidation.message });
            }
            staff.assignedDeskNumber = Number(deskNumber);
        } else if (requestedServiceIds.length > 0 && staff.assignedDeskNumber) {
            const maxDeskCount = assignedServices.reduce((max: number, service: any) => Math.max(max, service.deskCount || 1), 1);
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
            .populate('assignedServiceIds', 'name subCity woreda category')
            .select(STAFF_SELECT_FIELDS);

        res.json(updated);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};
