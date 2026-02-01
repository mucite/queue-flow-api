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
    const today = new Date().toISOString().split('T')[0];
    const startOfDay = `${today}T00:00:00.000Z`;
    const endOfDay = `${today}T23:59:59.999Z`;

    // Use aggregation with $lookup to avoid N+1 query (1 query instead of 101 for 100 appointments)
    const list = await Appointment.aggregate([
        {
            $match: {
                serviceId: { $in: serviceIds.map(id => new mongoose.Types.ObjectId(id)) },
                status: { $in: ['WAITING', 'SERVING'] },
                appointmentDate: { $gte: startOfDay, $lt: endOfDay }
            }
        },
        { $sort: { appointmentDate: 1, queueNumber: 1 } },
        {
            $lookup: {
                from: 'users',
                localField: 'userId',
                foreignField: '_id',
                as: 'user'
            }
        },
        { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
        {
            $project: {
                queueNumber: 1,
                status: 1,
                appointmentDate: 1,
                assignedDeskNumber: 1,
                userId: {
                    _id: '$user._id',
                    firstName: '$user.firstName',
                    fatherName: '$user.fatherName'
                }
            }
        }
    ]);

    const serving = list.filter(item => item.status === 'SERVING');
    const waiting = list.filter(item => item.status === 'WAITING');

    return { serving, waiting };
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
    const { serviceIds, error } = await resolveServiceIds(req.query.serviceId, req.query.slug);
    if (error) {
        return res.status(400).json({ message: error });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    if (typeof (res as any).flushHeaders === 'function') {
        (res as any).flushHeaders();
    }

    const clientId = addPublicClient(serviceIds, res);
    res.write('event: connected\n');
    res.write(`data: ${JSON.stringify({ ok: true })}\n\n`);

    const heartbeatId = setInterval(() => {
        res.write(': keep-alive\n\n');
    }, 25000);

    req.on('close', () => {
        clearInterval(heartbeatId);
        removePublicClient(clientId);
    });
};
