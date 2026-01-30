import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User, { IUser } from '../models/User.js';
import Service from '../models/Service.js';
import { logSecurityEvent } from '../utils/security.js';
import { logAudit, getClientIp } from '../utils/audit.js';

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

const buildFlexibleRegex = (digits: string) => {
    if (!digits) return null;
    const spaced = digits.split('').join('\\D*');
    return new RegExp(`^\\D*${spaced}\\D*$`);
};

const buildPhoneCandidates = (normalized: string) => {
    const candidates = new Set<string>();
    if (!normalized) return [];
    candidates.add(normalized);
    if (normalized.startsWith('0') && normalized.length === 10) {
        candidates.add(`251${normalized.slice(1)}`);
    }
    if (normalized.startsWith('251') && normalized.length === 12) {
        candidates.add(`0${normalized.slice(3)}`);
    }
    if (normalized.length === 9 && (normalized.startsWith('9') || normalized.startsWith('7'))) {
        candidates.add(`0${normalized}`);
    }
    return Array.from(candidates);
};

export const register = async (req: Request, res: Response) => {
    try {
        const { firstName, fatherName, grandfatherName, phone, fin, password } = req.body;
        const normalizedPhone = normalizeEthiopianPhone(phone);

        // Validate FIN format: 12 digits, can be spaced as 4-4-4
        // The requirement says "as in _ _ _ _  _ _ _ _  _ _ _ _ and all digits"
        // We will remove spaces to check for 12 digits and store it.
        const cleanFin = fin.replace(/\s/g, '');
        if (!/^\d{12}$/.test(cleanFin)) {
            return res.status(400).json({ message: 'FIN must be 12 digits' });
        }

        // Re-format FIN to 4-4-4 for consistency if desired, or just store clean
        const formattedFin = cleanFin.replace(/(\d{4})(\d{4})(\d{4})/, '$1 $2 $3');

        const existingUser = await User.findOne({ $or: [{ phone: normalizedPhone }, { fin: formattedFin }] });
        if (existingUser) {
            return res.status(400).json({ message: 'Phone or FIN already registered' });
        }

        const hashed = await bcrypt.hash(password, 10);
        const user = await User.create({
            firstName,
            fatherName,
            grandfatherName,
            phone: normalizedPhone,
            fin: formattedFin,
            password: hashed,
            role: 'CUSTOMER' // Force role to CUSTOMER for public registration
        });

        await logAudit({
            userId: user._id,
            userRole: 'CUSTOMER',
            action: 'REGISTER',
            resource: 'User',
            resourceId: user._id,
            details: { phone: normalizedPhone, firstName, fatherName },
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

export const login = async (req: Request, res: Response) => {
    try {
        const { phone, password, role } = req.body;
        const normalizedPhone = normalizeEthiopianPhone(phone);
        const candidates = buildPhoneCandidates(normalizedPhone);
        const regexes = candidates.map(buildFlexibleRegex).filter(Boolean) as RegExp[];
        const orConditions = [
            ...candidates.map(candidate => ({ phone: candidate })),
            ...regexes.map(regex => ({ phone: { $regex: regex } }))
        ];
        const query = orConditions.length > 0 ? { $or: orConditions } : { phone: normalizedPhone };
        const user = await User.findOne(query);
        if (!user || user.deletedAt) {
            await logSecurityEvent({
                type: 'LOGIN_FAILED',
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                path: req.originalUrl,
                method: req.method,
                message: 'Login failed - user not found',
                meta: { phone: String(phone || '') }
            });
            return res.status(401).json({ message: 'Phone number or password does not match. Please check and try again.' });
        }

        // Check if account is frozen (declined/rejected)
        if (user.isFrozen) {
            const reason = user.frozenReason || 'No reason provided';
            return res.status(403).json({
                message: `Your provider registration has been declined. Reason: ${reason}`
            });
        }

        const match = await bcrypt.compare(password, user.password);
        if (!match) {
            await logSecurityEvent({
                type: 'LOGIN_FAILED',
                userId: String(user._id),
                ip: getClientIp(req),
                userAgent: req.headers['user-agent'],
                path: req.originalUrl,
                method: req.method,
                message: 'Login failed - incorrect password',
                meta: { phone: String(phone || '') }
            });
            return res.status(401).json({ message: 'Phone number or password does not match. Please check and try again.' });
        }

        // Check role BEFORE checking isActive - so we show "wrong login page" instead of "pending approval"
        if (role) {
            const normalizedRole = String(role).toUpperCase();
            if (!['ADMIN', 'STAFF', 'CUSTOMER', 'PROVIDER'].includes(normalizedRole)) {
                return res.status(400).json({ message: 'Invalid role' });
            }
            if (user.role !== normalizedRole) {
                // Provide specific message based on role mismatch
                let message = 'Wrong account type. ';
                if (normalizedRole === 'CUSTOMER' && user.role !== 'CUSTOMER') {
                    message += 'Use business login instead.';
                } else if (normalizedRole !== 'CUSTOMER' && user.role === 'CUSTOMER') {
                    message += 'Use customer login instead.';
                } else if (user.role === 'PROVIDER') {
                    message += 'Providers must use the business login page.';
                } else {
                    message += 'Please use the correct login page.';
                }
                return res.status(400).json({ message });
            }
        }

        // Check isActive AFTER role validation
        if (user.isActive === false) {
            // Provide specific message for providers waiting approval
            if (user.role === 'PROVIDER') {
                return res.status(403).json({
                    message: 'Your provider registration is pending admin approval. You will be notified once approved.'
                });
            }
            return res.status(403).json({ message: 'Account deactivated. Contact support.' });
        }

        const token = jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET!, { expiresIn: '2h' });
        res.cookie('qf_token', token, {
            httpOnly: true,
            sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
            secure: process.env.NODE_ENV === 'production',
            maxAge: 2 * 60 * 60 * 1000,
            path: '/'
        });

        await logAudit({
            userId: user._id,
            userRole: user.role as any,
            action: 'LOGIN',
            resource: 'User',
            resourceId: user._id,
            details: { phone: normalizedPhone, role: user.role },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        res.json({ role: user.role });
    } catch (error: any) {
        if (error?.code === 11000) {
            return res.status(400).json({ message: 'Phone or FIN already registered' });
        }
        res.status(500).json({ message: error.message });
    }
};

export const registerStaff = async (req: Request, res: Response) => {
    try {
        const { firstName, fatherName, grandfatherName, phone, password, serviceId, serviceIds, subCity, woreda, deskNumber, roleTitle } = req.body;
        const normalizedPhone = normalizeEthiopianPhone(phone);

        if (!/^(09|07)\d{8}$/.test(String(normalizedPhone))) {
            return res.status(400).json({ message: 'Phone number must be 10 digits and start with 09 or 07' });
        }

        const existingUser = await User.findOne({ phone: normalizedPhone });
        if (existingUser) {
            return res.status(400).json({ message: 'Phone already registered' });
        }

        const requestedServiceIds = Array.isArray(serviceIds)
            ? serviceIds
            : (serviceId ? [serviceId] : []);

        if (requestedServiceIds.length === 0) {
            return res.status(400).json({ message: 'Service assignment is required for staff' });
        }

        const services = await Service.find({ _id: { $in: requestedServiceIds }, deletedAt: null });
        if (services.length !== requestedServiceIds.length) {
            return res.status(404).json({ message: 'Service not found' });
        }

        const primaryService = services[0];
        if ((subCity && subCity !== primaryService.subCity) || (woreda && woreda !== primaryService.woreda)) {
            return res.status(400).json({ message: 'Assigned location does not match service' });
        }
        if (deskNumber) {
            const desk = Number(deskNumber);
            const maxDeskCount = services.reduce((max, service) => Math.max(max, service.deskCount || 1), 1);
            if (!Number.isFinite(desk) || desk < 1 || desk > maxDeskCount) {
                return res.status(400).json({ message: 'Invalid desk assignment' });
            }
        }

        const hashed = await bcrypt.hash(password, 10);
        const user = await User.create({
            firstName,
            fatherName,
            grandfatherName,
            phone: normalizedPhone,
            password: hashed,
            role: 'STAFF',
            assignedServiceId: primaryService._id,
            assignedServiceIds: services.map(service => service._id),
            assignedSubCity: primaryService.subCity,
            assignedWoreda: primaryService.woreda,
            assignedDeskNumber: deskNumber ? Number(deskNumber) : undefined,
            staffRoleTitle: roleTitle
        });

        const adminUser = (req as any).user;
        await logAudit({
            userId: adminUser?.id,
            userRole: adminUser?.role || 'ADMIN',
            action: 'STAFF_CREATE',
            resource: 'User',
            resourceId: user._id,
            details: { phone: normalizedPhone, firstName, serviceIds: requestedServiceIds },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        res.status(201).json({
            id: user._id,
            firstName: user.firstName,
            role: user.role
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const logout = async (req: Request, res: Response) => {
    const user = (req as any).user;

    if (user) {
        await logAudit({
            userId: user.id,
            userRole: user.role,
            action: 'LOGOUT',
            resource: 'User',
            resourceId: user.id,
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });
    }

    res.clearCookie('qf_token', {
        httpOnly: true,
        sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/'
    });
    res.json({ success: true });
};
