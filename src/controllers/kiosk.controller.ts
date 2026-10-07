import { Request, Response } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Service from '../models/Service.js';
import { estimateWalkIn, issueWalkInTicket, type TicketRefusal } from '../services/walkInTicket.service.js';
import { logAudit, getClientIp } from '../utils/audit.js';

interface AuthRequest extends Request { user?: any }

const KIOSK_SERVICE_FIELDS = 'name branch category status isActive deletedAt providerUserId providerName subCity woreda startTime endTime slotInterval deskCount breakPeriods availableDays walkInBookingEnabled maxWalkInsPerDay dailyCapacity';

const REFUSAL_STATUS: Record<TicketRefusal, number> = {
    KIOSK_DISABLED: 403,
    UNAVAILABLE: 409,
    CLOSED_TODAY: 409,
    DAY_FULL: 409,
    QUOTA_REACHED: 409,
    COME_BACK_LATER: 409,
};

const newToken = () => crypto.randomBytes(24).toString('base64url');

// The business behind a kiosk link, if the link is still valid and the
// business is open for business
const providerForToken = async (token: unknown) => {
    if (typeof token !== 'string' || token.length < 20 || token.length > 64) return null;
    const provider = await User.findOne({ ticketKioskToken: token, role: 'PROVIDER', deletedAt: null })
        .select('businessName firstName isFrozen isActive').lean();
    if (!provider || provider.isFrozen || provider.isActive === false) return null;
    return provider;
};

/**
 * GET /kiosk/:token — what the kiosk shows: each service and whether a
 * ticket can be printed for it now. Polled by the kiosk, so reads only.
 */
export const getKiosk = async (req: Request, res: Response) => {
    try {
        const provider = await providerForToken(req.params.token);
        if (!provider) return res.status(404).json({ error: 'KIOSK_NOT_FOUND' });

        const services = await Service.find({
            providerUserId: provider._id,
            deletedAt: null,
            status: 'ACTIVE',
            walkInBookingEnabled: { $ne: false },
        }).select(KIOSK_SERVICE_FIELDS).sort({ name: 1 }).lean();

        const items = await Promise.all(services.map(async sv => {
            const est = await estimateWalkIn(sv);
            return {
                _id: sv._id,
                name: sv.name,
                branch: sv.branch,
                category: sv.category,
                available: est.ok,
                reason: est.ok ? undefined : est.reason,
                retryAt: est.ok ? undefined : est.retryAt,
                nextTime: est.ok ? est.time : undefined,
                waiting: est.ok ? est.ahead : undefined,
            };
        }));

        res.json({ businessName: provider.businessName || provider.firstName, services: items });
    } catch (err: any) {
        console.error('[Kiosk] status:', err);
        res.status(500).json({ error: 'KIOSK_ERROR' });
    }
};

/**
 * POST /kiosk/:token/tickets — print a ticket for one service.
 */
export const issueKioskTicket = async (req: Request, res: Response) => {
    try {
        const provider = await providerForToken(req.params.token);
        if (!provider) return res.status(404).json({ error: 'KIOSK_NOT_FOUND' });

        const { serviceId } = req.body ?? {};
        if (!mongoose.Types.ObjectId.isValid(String(serviceId))) return res.status(400).json({ error: 'INVALID_SERVICE' });
        const service = await Service.findOne({ _id: serviceId, providerUserId: provider._id }).select(KIOSK_SERVICE_FIELDS).lean();
        if (!service) return res.status(404).json({ error: 'INVALID_SERVICE' });

        const result = await issueWalkInTicket(service);
        if (!result.ok) return res.status(REFUSAL_STATUS[result.reason]).json({ error: result.reason, retryAt: result.retryAt });

        void logAudit({
            userId: provider._id,
            userRole: 'SYSTEM',
            action: 'KIOSK_TICKET',
            resource: 'Appointment',
            resourceId: result.appointmentId,
            details: { serviceId: String(service._id), queueNumber: result.queueNumber, time: result.time },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
            status: 'SUCCESS',
        }).catch(() => undefined);

        res.status(201).json({
            queueNumber: result.queueNumber,
            time: result.time,
            ahead: result.ahead,
            service: { _id: service._id, name: service.name, branch: service.branch, category: service.category },
            businessName: provider.businessName || provider.firstName,
            issuedAt: new Date().toISOString(),
        });
    } catch (err: any) {
        console.error('[Kiosk] ticket:', err);
        res.status(500).json({ error: 'KIOSK_ERROR' });
    }
};

/** GET /providers/me/ticket-kiosk — the kiosk link's secret, made on first ask */
export const getMyKioskToken = async (req: AuthRequest, res: Response) => {
    try {
        const me = await User.findById(req.user.id).select('ticketKioskToken').lean();
        if (me?.ticketKioskToken) return res.json({ token: me.ticketKioskToken });
        const token = newToken();
        await User.updateOne({ _id: req.user.id, ticketKioskToken: { $exists: false } }, { $set: { ticketKioskToken: token } });
        const after = await User.findById(req.user.id).select('ticketKioskToken').lean();
        res.json({ token: after?.ticketKioskToken });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};

/** POST /providers/me/ticket-kiosk/rotate — old link stops printing at once */
export const rotateMyKioskToken = async (req: AuthRequest, res: Response) => {
    try {
        const token = newToken();
        await User.updateOne({ _id: req.user.id }, { $set: { ticketKioskToken: token } });
        void logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'KIOSK_LINK_ROTATED',
            resource: 'User',
            resourceId: req.user.id,
            ip: getClientIp(req),
            status: 'SUCCESS',
        }).catch(() => undefined);
        res.json({ token });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};
