import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Appointment from '../models/Appointment.js';
import Service from '../models/Service.js';
import { addPublicClient, removePublicClient } from '../utils/publicQueueBus.js';

const parseList = (value: unknown) => {
    if (typeof value !== 'string') return [];
    return value.split(',').map(item => item.trim()).filter(Boolean);
};

const resolveServiceIds = async (serviceIdParam: unknown, slugParam: unknown) => {
    const resolved: string[] = [];
    if (typeof serviceIdParam === 'string') {
        const ids = parseList(serviceIdParam);
        const invalid = ids.filter(id => !mongoose.Types.ObjectId.isValid(id));
        if (invalid.length > 0) {
            return { serviceIds: [], error: 'Valid serviceId or slug is required' };
        }
        resolved.push(...ids);
    }
    if (typeof slugParam === 'string') {
        const slugs = parseList(slugParam);
        if (slugs.length > 0) {
            const services = await Service.find({ publicSlug: { $in: slugs }, deletedAt: null }).select('_id');
            resolved.push(...services.map(service => String(service._id)));
        }
    }
    const unique = Array.from(new Set(resolved));
    if (unique.length === 0) {
        return { serviceIds: [], error: 'Valid serviceId or slug is required' };
    }
    return { serviceIds: unique, error: '' };
};

const buildQueuePayload = async (serviceIds: string[]) => {
    // Day boundaries must be computed in EAT, matching how appointments are
    // stored and how every other query in the codebase scopes a day. Deriving
    // "today" from toISOString() used UTC, so between 00:00 and 03:00 EAT the
    // display queried the previous day and showed a stale or empty queue.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa' }).format(new Date());
    const startOfDay = new Date(`${today}T00:00:00.000+03:00`).toISOString();
    const endOfDay = new Date(`${today}T23:59:59.999+03:00`).toISOString();

    // Public and unauthenticated, so it carries no customer details: the
    // screen only shows numbers. Staff see names through their own
    // authenticated queue endpoint.
    const list = await Appointment.aggregate([
        {
            $match: {
                serviceId: { $in: serviceIds.map(id => new mongoose.Types.ObjectId(id)) },
                status: { $in: ['WAITING', 'SERVING'] },
                appointmentDate: { $gte: startOfDay, $lte: endOfDay }
            }
        },
        { $sort: { appointmentDate: 1, queueNumber: 1 } },
        {
            $project: {
                queueNumber: 1,
                status: 1,
                appointmentDate: 1,
                assignedDeskNumber: 1,
                serviceId: 1,
                // Plain ISO strings (null when unset), so the response
                // middleware leaves them alone instead of expanding each
                // Date into { iso, ethiopian }. The screen only compares times.
                calledAt: { $dateToString: { date: '$calledAt' } },
                arrivedAt: { $dateToString: { date: '$arrivedAt' } },
                onHold: { $gt: ['$onHoldSince', null] },
                // Rank only, never the reason: the screen is public
                rank: { $switch: { branches: [
                    { case: { $eq: ['$priority', 'EMERGENCY'] }, then: 0 },
                    { case: { $gt: ['$priority', null] }, then: 1 },
                ], default: 2 } },
            }
        }
    ]);
    // Priority patients (elderly, emergency...) are called first, so the
    // screen lists them first; the same order the staff queue uses
    // (stable, so booked-time order holds within each rank)
    list.sort((x, y) => x.rank - y.rank);

    const serving = list.filter(item => item.status === 'SERVING').map(({ rank, ...item }) => item);
    // Someone away for a test isn't in the line the room sees
    const waiting = list.filter(item => item.status === 'WAITING' && !item.onHold).map(({ onHold, rank, ...item }) => item);

    // Every service numbers its queue from 1, so a screen showing several needs
    // to say which service each number belongs to. Order follows the request.
    // The category lets the screen use the sector's own words: a clinic calls
    // you to a room, a salon to a chair, a bank to a window.
    const names = await Service.find({ _id: { $in: serviceIds } }).select('name providerName category deskLabels').lean();
    const byId = new Map(names.map(sv => [String(sv._id), sv]));
    const services = serviceIds
        .filter(id => byId.has(id))
        .map(id => ({
            _id: id,
            name: byId.get(id)!.name,
            category: byId.get(id)!.category ?? 'OTHER',
            // Own room or chair names, by desk number; the screen shows these
            deskLabels: (byId.get(id)! as any).deskLabels ?? [],
            waitingCount: waiting.filter(item => String(item.serviceId) === id).length,
        }));

    // Business name for the screen's header
    const business = names.find(sv => sv.providerName)?.providerName ?? '';

    return { serving, waiting, services, business };
};

export const getQueue = async (req: Request, res: Response) => {
    try {
        const { serviceIds, error } = await resolveServiceIds(req.query.serviceId, req.query.slug);
        if (error) {
            return res.status(400).json({ message: error });
        }
        const payload = await buildQueuePayload(serviceIds);
        res.json(payload);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const connectQueueEvents = async (req: Request, res: Response) => {
    try {
        const { serviceIds, error } = await resolveServiceIds(req.query.serviceId, req.query.slug);
        if (error) {
            return res.status(400).json({ message: error });
        }

        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no'); // Disable nginx buffering

        if (typeof (res as any).flushHeaders === 'function') {
            (res as any).flushHeaders();
        }

        const clientId = addPublicClient(serviceIds, res);

        // Safe write helper
        const safeWrite = (data: string): boolean => {
            if (res.writableEnded || res.destroyed) {
                return false;
            }
            try {
                return res.write(data);
            } catch (error) {
                console.error('SSE write error:', error);
                return false;
            }
        };

        safeWrite('event: connected\n');
        safeWrite(`data: ${JSON.stringify({ ok: true })}\n\n`);

        const heartbeatId = setInterval(() => {
            if (!safeWrite(': keep-alive\n\n')) {
                clearInterval(heartbeatId);
                removePublicClient(clientId);
            }
        }, 25000);

        req.on('close', () => {
            clearInterval(heartbeatId);
            removePublicClient(clientId);
        });

        res.on('error', (error) => {
            console.error('SSE connection error:', error);
            clearInterval(heartbeatId);
            removePublicClient(clientId);
        });
    } catch (error) {
        console.error('Failed to establish SSE connection:', error);
        if (!res.headersSent) {
            res.status(500).json({ message: 'Failed to establish event stream' });
        }
    }
};
