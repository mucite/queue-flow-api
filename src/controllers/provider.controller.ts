import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import Service from '../models/Service.js';
import ProviderSubscription from '../models/ProviderSubscription.js';
import Appointment from '../models/Appointment.js';
import { sendToRole } from '../utils/eventBus.js';
import { sendQueueUpdate } from '../utils/publicQueueBus.js';
import { logAudit, getClientIp } from '../utils/audit.js';
import { invalidateProviderCaches } from '../utils/providerQueries.js';
import { invalidateSubscriptionCache } from '../utils/subscriptionLimits.js';
import { getTierPrice, SubscriptionTier } from '../config/subscription.config.js';
import { cacheService } from '../services/cache.service.js';

const DEFAULT_AVAILABLE_DAYS = [1, 2, 3, 4, 5, 6];

const parseTimeToMinutes = (value?: string) => {
    if (!value) return null;
    const match = value.match(/^(\d{2}):(\d{2})$/);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return hours * 60 + minutes;
};

interface AuthRequest extends Request { user?: any }

const normalizeSlug = (value: string) => value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '')
    .substring(0, 40);

const buildUniqueSlug = async (base: string) => {
    const seed = normalizeSlug(base) || 'service';
    for (let i = 0; i < 10; i += 1) {
        const suffix = Math.random().toString(36).slice(2, 6);
        const candidate = `${seed}-${suffix}`;
        const exists = await Service.exists({ publicSlug: candidate });
        if (!exists) return candidate;
    }
    return `${seed}-${Date.now().toString(36).slice(-4)}`;
};

const normalizePhone = (value: unknown) => String(value || '').replace(/\D/g, '');
const normalizeEthiopianPhone = (value: unknown) => {
    const digits = normalizePhone(value);
    if (digits.length === 12 && digits.startsWith('251')) {
        return `0${digits.slice(3)}`;
    }
    if (digits.length === 9 && (digits.startsWith('9') || digits.startsWith('7'))) {
        return `0${digits}`;
    }
    return digits;
};

export const registerProvider = async (req: Request, res: Response) => {
    try {
        const { firstName, fatherName, grandfatherName, phone, email, password, businessName, licenseNumber, category, address, buildingName, subCity, woreda, serviceList, deskCount, slotInterval, payoutMethod, payoutAccountName, payoutAccountNumber, payoutBankName, payoutMobileName, payoutMobilePhone, payoutMobileProvider, tier } = req.body;
        const normalizedPhone = normalizeEthiopianPhone(phone);

        // Validate tier
        const selectedTier = (tier || 'FREE') as SubscriptionTier;
        if (!['FREE', 'STANDARD', 'PRO'].includes(selectedTier)) {
            return res.status(400).json({ message: 'Invalid tier. Must be FREE, STANDARD, or PRO' });
        }

        if (!licenseNumber || !/^\d{10}$/.test(String(licenseNumber))) {
            return res.status(400).json({ message: 'License number must be exactly 10 digits' });
        }

        const phoneValue = String(normalizedPhone || '');
        if (!/^(09|07)\d{8}$/.test(phoneValue)) {
            return res.status(400).json({ message: 'Phone number must be 10 digits and start with 09 or 07' });
        }

        if (payoutMethod && !['BANK', 'MOBILE'].includes(String(payoutMethod))) {
            return res.status(400).json({ message: 'Invalid payout method' });
        }
        if (payoutMethod === 'BANK') {
            if (!payoutAccountName || !payoutAccountNumber) {
                return res.status(400).json({ message: 'Bank account name and number are required' });
            }
        }
        if (payoutMethod === 'MOBILE') {
            if (!payoutMobileName || !payoutMobilePhone) {
                return res.status(400).json({ message: 'Mobile payment name and phone are required' });
            }
            if (!/^(09|07)\d{8}$/.test(String(payoutMobilePhone))) {
                return res.status(400).json({ message: 'Mobile payment phone must be 10 digits and start with 09 or 07' });
            }
        }

        const existingUser = await User.findOne({ $or: [{ phone: normalizedPhone }, { licenseNumber }] });
        if (existingUser) {
            // Provide more helpful message if provider is already registered
            if (existingUser.role === 'PROVIDER') {
                if (existingUser.isActive === false) {
                    return res.status(400).json({
                        message: 'You have already registered. Your application is pending admin approval. Please wait for notification.'
                    });
                } else if (existingUser.isFrozen) {
                    return res.status(400).json({
                        message: 'Your registration was declined. Please contact support for more information.'
                    });
                } else {
                    return res.status(400).json({
                        message: 'This phone or license number is already registered. Please use the login page.'
                    });
                }
            }
            return res.status(400).json({ message: 'Phone or license number already registered' });
        }

        const hashed = await bcrypt.hash(password, 10);
        const provider = await User.create({
            firstName,
            fatherName,
            grandfatherName,
            phone: normalizedPhone,
            email,
            password: hashed,
            role: 'PROVIDER',
            businessName,
            licenseNumber,
            address,
            buildingName,
            providerSubCity: subCity,
            providerWoreda: woreda,
            payoutMethod,
            payoutAccountName,
            payoutAccountNumber,
            payoutBankName,
            payoutMobileName,
            payoutMobilePhone,
            payoutMobileProvider,
            isActive: false // Provider must be approved by admin before login
        });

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

        // Validate category if provided
        const validCategories = [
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
        ];

        if (category && !validCategories.includes(category)) {
            return res.status(400).json({ message: 'Invalid service category' });
        }

        const createdPayload = [];
        for (const name of services) {
            const publicSlug = await buildUniqueSlug(`${businessName || 'provider'}-${name}`);
            createdPayload.push({
                name,
                subCity,
                woreda,
                providerName: businessName,
                category: category || 'OTHER', // Use provided category or default to OTHER
                deskCount: Number(deskCount) || 1,
                slotInterval: Number(slotInterval) || 30,
                status: 'PENDING',
                providerUserId: provider._id,
                address,
                buildingName,
                publicSlug
            });
        }
        const created = await Service.insertMany(createdPayload);
        sendToRole('ADMIN', 'provider-service-created', {
            count: created.length,
            services: created.map(service => ({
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

        await logAudit({
            userId: provider._id,
            userRole: 'PROVIDER',
            action: 'PROVIDER_REGISTER',
            resource: 'User',
            resourceId: provider._id,
            details: { businessName, serviceCount: created.length, phone: normalizedPhone, tier: selectedTier },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        // Create initial subscription record (no payment yet)
        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        const tierPrice = getTierPrice(selectedTier);

        // Check if subscription already exists for this provider+period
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
                    status: 'PENDING', // All tiers start as PENDING until admin approval
                    autoRenew: true
                });
            } catch (subError: any) {
                console.error('Subscription creation failed:', subError);
                // Don't fail the whole registration if subscription fails
                // The subscription can be created later by admin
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
        const services = await Service.find({ providerUserId: req.user.id, deletedAt: null });
        const needsSlug = services.filter(service => !service.publicSlug);

        if (needsSlug.length > 0) {
            // Generate all slugs in parallel
            const slugPromises = needsSlug.map(service =>
                buildUniqueSlug(`${service.providerName || 'provider'}-${service.name}`)
            );
            const slugs = await Promise.all(slugPromises);

            // Batch update using bulkWrite
            const bulkOps = needsSlug.map((service, index) => ({
                updateOne: {
                    filter: { _id: service._id },
                    update: { $set: { publicSlug: slugs[index] } }
                }
            }));

            await Service.bulkWrite(bulkOps);

            // Update in-memory objects for response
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
        const provider = await User.findById(req.user.id).select('firstName fatherName grandfatherName phone email businessName licenseNumber address buildingName providerSubCity providerWoreda payoutMethod payoutAccountName payoutAccountNumber payoutBankName payoutMobileName payoutMobilePhone payoutMobileProvider');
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
        const { email, address, buildingName, subCity, woreda, payoutMethod, payoutAccountName, payoutAccountNumber, payoutBankName, payoutMobileName, payoutMobilePhone, payoutMobileProvider } = req.body;
        if (!subCity || !woreda) {
            return res.status(400).json({ message: 'Subcity and woreda are required' });
        }
        if (payoutMethod && !['BANK', 'MOBILE'].includes(String(payoutMethod))) {
            return res.status(400).json({ message: 'Invalid payout method' });
        }
        if (payoutMethod === 'BANK') {
            if (!payoutAccountName || !payoutAccountNumber) {
                return res.status(400).json({ message: 'Bank account name and number are required' });
            }
        }
        if (payoutMethod === 'MOBILE') {
            if (!payoutMobileName || !payoutMobilePhone) {
                return res.status(400).json({ message: 'Mobile payment name and phone are required' });
            }
        }
        const provider = await User.findByIdAndUpdate(
            req.user.id,
            { email, address, buildingName, providerSubCity: subCity, providerWoreda: woreda, payoutMethod, payoutAccountName, payoutAccountNumber, payoutBankName, payoutMobileName, payoutMobilePhone, payoutMobileProvider },
            { new: true }
        ).select('firstName fatherName grandfatherName phone email businessName licenseNumber address buildingName providerSubCity providerWoreda payoutMethod payoutAccountName payoutAccountNumber payoutBankName payoutMobileName payoutMobilePhone payoutMobileProvider');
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
        const { name, category, subCity, woreda, deskCount, slotInterval, address, availableDays, startTime, endTime, breakPeriods } = req.body;
        const provider = await User.findById(req.user.id).select('businessName providerSubCity providerWoreda');
        if (!provider) {
            return res.status(404).json({ message: 'Provider not found' });
        }
        if (!name) {
            return res.status(400).json({ message: 'Service name is required' });
        }
        if (!provider.providerSubCity || !provider.providerWoreda) {
            if (subCity && woreda) {
                provider.providerSubCity = subCity;
                provider.providerWoreda = woreda;
                await provider.save();
            } else {
                return res.status(400).json({ message: 'Provider location is required before adding services' });
            }
        }
        const publicSlug = await buildUniqueSlug(`${provider.businessName || 'provider'}-${name}`);
        const normalizedDays = Array.isArray(availableDays)
            ? availableDays.map((day: any) => Number(day)).filter((day: number) => Number.isFinite(day) && day >= 0 && day <= 6)
            : [];
        const finalDays = normalizedDays.length > 0 ? normalizedDays : DEFAULT_AVAILABLE_DAYS;
        const finalStartTime = startTime || '08:00';
        const finalEndTime = endTime || '17:00';
        const startMinutes = parseTimeToMinutes(finalStartTime);
        const endMinutes = parseTimeToMinutes(finalEndTime);
        if (startMinutes === null || endMinutes === null || endMinutes <= startMinutes) {
            return res.status(400).json({ message: 'Invalid service hours' });
        }

        // Validate category if provided
        const validCategories = [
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
        ];

        if (category && !validCategories.includes(category)) {
            return res.status(400).json({ message: 'Invalid service category' });
        }

        const service = await Service.create({
            name,
            category: category || 'OTHER', // Use provided category or default to OTHER
            subCity: provider.providerSubCity,
            woreda: provider.providerWoreda,
            providerName: provider.businessName,
            deskCount: Number(deskCount) || 1,
            slotInterval: Number(slotInterval) || 30,
            status: 'PENDING',
            providerUserId: req.user.id,
            address,
            publicSlug,
            availableDays: finalDays,
            startTime: finalStartTime,
            endTime: finalEndTime,
            breakPeriods: Array.isArray(breakPeriods) ? breakPeriods : []
        });
        sendToRole('ADMIN', 'provider-service-created', {
            count: 1,
            services: [{
                _id: service._id,
                name: service.name,
                providerName: service.providerName,
                subCity: service.subCity,
                woreda: service.woreda,
                address: service.address,
                buildingName: service.buildingName,
                providerUserId: service.providerUserId
            }]
        });

        await logAudit({
            userId: req.user.id,
            userRole: 'PROVIDER',
            action: 'SERVICE_CREATE',
            resource: 'Service',
            resourceId: service._id,
            details: { name, subCity: service.subCity, woreda: service.woreda },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        // Invalidate caches after service creation
        await Promise.all([
            invalidateProviderCaches(req.user.id),
            invalidateSubscriptionCache(req.user.id),
            cacheService.invalidateServiceList('services:list:*')
        ]);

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
        const { name, subCity, woreda, deskCount, slotInterval, address, availableDays, startTime, endTime, breakPeriods } = req.body;
        if (name) service.name = name;
        const provider = await User.findById(req.user.id).select('providerSubCity providerWoreda');
        if (provider?.providerSubCity && provider?.providerWoreda) {
            service.subCity = provider.providerSubCity;
            service.woreda = provider.providerWoreda;
        } else {
            if (subCity) service.subCity = subCity;
            if (woreda) service.woreda = woreda;
        }
        if (address !== undefined) service.address = address;
        if (deskCount) {
            const count = Number(deskCount);
            if (!Number.isFinite(count) || count < 1) {
                return res.status(400).json({ message: 'Invalid desk count' });
            }
            service.deskCount = count;
        }
        if (slotInterval) {
            const interval = Number(slotInterval);
            if (!Number.isFinite(interval) || interval < 5) {
                return res.status(400).json({ message: 'Invalid time gap' });
            }
            service.slotInterval = interval;
        }
        if (Array.isArray(availableDays)) {
            const normalizedDays = availableDays
                .map((day: any) => Number(day))
                .filter((day: number) => Number.isFinite(day) && day >= 0 && day <= 6);
            service.availableDays = normalizedDays.length > 0 ? normalizedDays : DEFAULT_AVAILABLE_DAYS;
        }
        if (startTime || endTime) {
            const nextStart = startTime || service.startTime || '08:00';
            const nextEnd = endTime || service.endTime || '17:00';
            const startMinutes = parseTimeToMinutes(nextStart);
            const endMinutes = parseTimeToMinutes(nextEnd);
            if (startMinutes === null || endMinutes === null || endMinutes <= startMinutes) {
                return res.status(400).json({ message: 'Invalid service hours' });
            }
            service.startTime = nextStart;
            service.endTime = nextEnd;
        }
        if (Array.isArray(breakPeriods)) {
            service.breakPeriods = breakPeriods;
        }
        await service.save();

        await logAudit({
            userId: req.user.id,
            userRole: 'PROVIDER',
            action: 'SERVICE_UPDATE',
            resource: 'Service',
            resourceId: service._id,
            details: { name: service.name, changes: { name, subCity, woreda, deskCount, slotInterval } },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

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

        // Get today's date in YYYY-MM-DD format
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const todayString = today.toISOString().split('T')[0];

        // Check for any bookings today or in the future (excluding cancelled, completed, missed)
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

        // No need to cancel or refund past appointments
        // - Completed appointments: customer attended and paid, keep as-is
        // - Missed appointments: customer missed it, keep as-is
        // - Cancelled appointments: already cancelled, keep as-is

        // Update staff members who have this service assigned
        const staffMembers = await User.find({
            role: 'STAFF',
            deletedAt: null,
            $or: [
                { assignedServiceId: service._id },
                { assignedServiceIds: service._id }
            ]
        }).select('_id assignedServiceId assignedServiceIds assignedDeskNumber');

        // Remove the service from all staff members' assignedServiceIds
        await User.updateMany(
            { _id: { $in: staffMembers.map(s => s._id) } },
            { $pull: { assignedServiceIds: service._id } }
        );

        // Identify staff who need updates (do NOT delete staff, only unassign them)
        const staffToUpdate: any[] = [];

        for (const member of staffMembers) {
            const serviceIds = Array.isArray(member.assignedServiceIds) && member.assignedServiceIds.length > 0
                ? member.assignedServiceIds
                : (member.assignedServiceId ? [member.assignedServiceId] : []);
            const remaining = serviceIds.filter(id => String(id) !== String(service._id));

            if (remaining.length === 0) {
                // Staff has no more assigned services - clear all assignments but keep the account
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
                            $set: {
                                assignedServiceIds: []
                            }
                        }
                    }
                });
            } else {
                // Need to update primary service and location
                const primaryService = await Service.findById(remaining[0]).select('subCity woreda deskCount');
                if (primaryService) {
                    const update: any = {
                        assignedServiceId: remaining[0],
                        assignedSubCity: primaryService.subCity,
                        assignedWoreda: primaryService.woreda
                    };

                    // Check if desk number needs to be reset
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

        // Execute bulk operations
        if (staffToUpdate.length > 0) {
            await User.bulkWrite(staffToUpdate);
        }

        await logAudit({
            userId: req.user.id,
            userRole: 'PROVIDER',
            action: 'SERVICE_DELETE',
            resource: 'Service',
            resourceId: service._id,
            details: { name: service.name, subCity: service.subCity, woreda: service.woreda },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        // Soft delete: mark as deleted instead of removing from database
        service.deletedAt = new Date();
        service.deletedBy = req.user.id;
        service.status = 'PENDING'; // Set status to PENDING so it doesn't appear in active listings
        await service.save();

        // Invalidate caches after service deletion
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
        const services = await Service.find({ providerUserId: req.user.id, deletedAt: null }).select('_id');

        if (services.length > 0) {
            // Check for pending subscriptions before rejecting deletion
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
        const services = await Service.find({ providerUserId: req.user.id, deletedAt: null }).select('_id');
        const serviceIds = services.map(s => s._id);
        const staff = await User.find({
            role: 'STAFF',
            $or: [
                { assignedServiceId: { $in: serviceIds } },
                { assignedServiceIds: { $in: serviceIds } }
            ]
        })
            .populate('assignedServiceId', 'name subCity woreda')
            .populate('assignedServiceIds', 'name subCity woreda')
            .select('firstName fatherName grandfatherName phone assignedServiceId assignedServiceIds assignedDeskNumber staffRoleTitle');
        res.json(staff);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const registerProviderStaff = async (req: AuthRequest, res: Response) => {
    try {
        const { firstName, fatherName, grandfatherName, phone, password, serviceId, serviceIds, deskNumber, roleTitle } = req.body;
        const requestedServiceIds = Array.isArray(serviceIds)
            ? serviceIds
            : (serviceId ? [serviceId] : []);

        if (requestedServiceIds.length === 0) {
            return res.status(400).json({ message: 'Service assignment is required for staff' });
        }
        if (!/^(09|07)\d{8}$/.test(String(phone))) {
            return res.status(400).json({ message: 'Phone number must be 10 digits and start with 09 or 07' });
        }

        const services = await Service.find({ _id: { $in: requestedServiceIds }, providerUserId: req.user.id, deletedAt: null });
        if (services.length !== requestedServiceIds.length) {
            return res.status(404).json({ message: 'Service not found' });
        }

        const existingUser = await User.findOne({ phone });
        if (existingUser) {
            return res.status(400).json({ message: 'Phone already registered' });
        }

        if (deskNumber) {
            const desk = Number(deskNumber);
            const maxDeskCount = services.reduce((max, service) => Math.max(max, service.deskCount || 1), 1);
            if (!Number.isFinite(desk) || desk < 1 || desk > maxDeskCount) {
                return res.status(400).json({ message: 'Invalid desk assignment' });
            }
        }

        const primaryService = services[0];
        const hashed = await bcrypt.hash(password, 10);
        const user = await User.create({
            firstName,
            fatherName,
            grandfatherName,
            phone,
            password: hashed,
            role: 'STAFF',
            assignedServiceId: primaryService._id,
            assignedServiceIds: services.map(service => service._id),
            assignedSubCity: primaryService.subCity,
            assignedWoreda: primaryService.woreda,
            assignedDeskNumber: deskNumber ? Number(deskNumber) : undefined,
            staffRoleTitle: roleTitle
        });

        await logAudit({
            userId: req.user.id,
            userRole: 'PROVIDER',
            action: 'STAFF_CREATE',
            resource: 'User',
            resourceId: user._id,
            details: { staffName: `${firstName} ${fatherName}`, phone, serviceIds: requestedServiceIds },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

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
        const services = await Service.find({ providerUserId: req.user.id, deletedAt: null }).select('_id');
        const serviceIds = services.map(s => s._id);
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

        await logAudit({
            userId: req.user.id,
            userRole: 'PROVIDER',
            action: 'STAFF_DELETE',
            resource: 'User',
            resourceId: staff._id,
            details: { staffName: `${staff.firstName} ${staff.fatherName}`, phone: staff.phone },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        await User.deleteOne({ _id: staff._id });
        res.json({ success: true });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};


export const updateProviderStaff = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const { firstName, fatherName, grandfatherName, phone, password, serviceId, serviceIds, deskNumber, roleTitle } = req.body;
        const providerServices = await Service.find({ providerUserId: req.user.id, deletedAt: null }).select('_id deskCount subCity woreda');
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
        if (phone && phone !== staff.phone) {
            if (!/^(09|07)\d{8}$/.test(String(phone))) {
                return res.status(400).json({ message: 'Phone number must be 10 digits and start with 09 or 07' });
            }
            const existing = await User.findOne({ phone });
            if (existing) {
                return res.status(400).json({ message: 'Phone already registered' });
            }
            staff.phone = phone;
        }
        if (firstName) staff.firstName = firstName;
        if (fatherName) staff.fatherName = fatherName;
        if (grandfatherName) staff.grandfatherName = grandfatherName;
        if (roleTitle !== undefined) staff.staffRoleTitle = roleTitle;
        if (password) {
            staff.password = await bcrypt.hash(password, 10);
        }

        let activeServiceIds = Array.isArray(staff.assignedServiceIds) && staff.assignedServiceIds.length > 0
            ? staff.assignedServiceIds
            : (staff.assignedServiceId ? [staff.assignedServiceId] : []);

        const requestedServiceIds = Array.isArray(serviceIds)
            ? serviceIds
            : (serviceId ? [serviceId] : []);

        if (requestedServiceIds.length > 0) {
            const services = await Service.find({ _id: { $in: requestedServiceIds }, providerUserId: req.user.id });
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

        if (deskNumber) {
            const desk = Number(deskNumber);
            const servicesForDesk = await Service.find({ _id: { $in: activeServiceIds } }).select('deskCount');
            const maxDeskCount = servicesForDesk.reduce((max, service) => Math.max(max, service.deskCount || 1), 1);
            if (!Number.isFinite(desk) || desk < 1 || desk > maxDeskCount) {
                return res.status(400).json({ message: 'Invalid desk assignment' });
            }
            staff.assignedDeskNumber = desk;
        } else if (requestedServiceIds.length > 0 && staff.assignedDeskNumber) {
            const servicesForDesk = await Service.find({ _id: { $in: activeServiceIds } }).select('deskCount');
            const maxDeskCount = servicesForDesk.reduce((max, service) => Math.max(max, service.deskCount || 1), 1);
            if (staff.assignedDeskNumber > maxDeskCount) {
                staff.assignedDeskNumber = undefined;
            }
        }

        await staff.save();

        await logAudit({
            userId: req.user.id,
            userRole: 'PROVIDER',
            action: 'STAFF_UPDATE',
            resource: 'User',
            resourceId: staff._id,
            details: {
                staffName: `${staff.firstName} ${staff.fatherName}`,
                changes: { firstName, fatherName, phone, serviceIds: requestedServiceIds, deskNumber }
            },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        const updated = await User.findById(staff._id)
            .populate('assignedServiceId', 'name subCity woreda')
            .populate('assignedServiceIds', 'name subCity woreda')
            .select('firstName fatherName grandfatherName phone assignedServiceId assignedServiceIds assignedDeskNumber staffRoleTitle');
        res.json(updated);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};
