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
    const list = await Appointment.find({
        serviceId: { $in: serviceIds },
        status: { $in: ['WAITING', 'SERVING'] },
        appointmentDate: { $gte: startOfDay, $lt: endOfDay }
    })
        .sort({ appointmentDate: 1, queueNumber: 1 })
        .populate('userId', 'firstName fatherName')
        .select('queueNumber status appointmentDate userId assignedDeskNumber');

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
