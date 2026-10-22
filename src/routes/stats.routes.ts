import { Router } from 'express';
import Appointment from '../models/Appointment.js';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import Service from '../models/Service.js';
const router = Router();

router.get('/daily', auth, role('ADMIN'), async (req,res)=>{
    // Get today's date range in ISO format
    const today = new Date().toISOString().split('T')[0];
    const startOfDay = `${today}T00:00:00.000Z`;
    const endOfDay = `${today}T23:59:59.999Z`;

    // Only count today's appointments (not entire collection)
    const dateFilter = { appointmentDate: { $gte: startOfDay, $lt: endOfDay } };

    const [total, completed] = await Promise.all([
        Appointment.countDocuments(dateFilter),
        Appointment.countDocuments({ ...dateFilter, status:'COMPLETED' })
    ]);
    res.json({ total, completed });
});

router.get('/summary', auth, role('ADMIN'), async (req, res) => {
    try {
        const { subCity, woreda, serviceId } = req.query as { subCity?: string; woreda?: string; serviceId?: string };
        const serviceQuery: any = {};
        if (subCity) serviceQuery.subCity = subCity;
        if (woreda) serviceQuery.woreda = woreda;
        if (serviceId) serviceQuery._id = serviceId;

        let serviceIds: any[] | null = null;
        if (Object.keys(serviceQuery).length > 0) {
            const services = await Service.find(serviceQuery).select('_id');
            serviceIds = services.map(s => s._id);
        }

        const appointmentQuery: any = {};
        if (serviceIds) appointmentQuery.serviceId = { $in: serviceIds };
        if (serviceId && !serviceIds) appointmentQuery.serviceId = serviceId;

        const [total, completed, cancelled, missed] = await Promise.all([
            Appointment.countDocuments(appointmentQuery),
            Appointment.countDocuments({ ...appointmentQuery, status: 'COMPLETED' }),
            Appointment.countDocuments({ ...appointmentQuery, status: 'CANCELLED' }),
            Appointment.countDocuments({ ...appointmentQuery, status: 'MISSED' })
        ]);
        const pending = await Appointment.countDocuments({
            ...appointmentQuery,
            status: { $in: ['WAITING', 'SERVING', 'SCHEDULED'] }
        });

        // Use aggregation with $lookup to join services in one query (no N+1)
        const providerAgg = await Appointment.aggregate([
            { $match: appointmentQuery },
            {
                $group: {
                    _id: '$serviceId',
                    total: { $sum: 1 },
                    completed: { $sum: { $cond: [{ $eq: ['$status', 'COMPLETED'] }, 1, 0] } },
                    cancelled: { $sum: { $cond: [{ $eq: ['$status', 'CANCELLED'] }, 1, 0] } },
                    missed: { $sum: { $cond: [{ $eq: ['$status', 'MISSED'] }, 1, 0] } },
                    pending: { $sum: { $cond: [{ $in: ['$status', ['WAITING', 'SERVING', 'SCHEDULED']] }, 1, 0] } }
                }
            },
            {
                $lookup: {
                    from: 'services',
                    localField: '_id',
                    foreignField: '_id',
                    as: 'service'
                }
            },
            { $unwind: { path: '$service', preserveNullAndEmptyArrays: true } }
        ]);

        const perProvider = providerAgg.map(p => ({
            serviceId: p._id,
            serviceName: p.service?.name || 'N/A',
            providerName: p.service?.providerName || 'N/A',
            subCity: p.service?.subCity || '',
            woreda: p.service?.woreda || '',
            total: p.total,
            completed: p.completed,
            pending: p.pending,
            cancelled: p.cancelled,
            missed: p.missed
        }));

        res.json({
            totals: { total, completed, pending, cancelled, missed },
            perProvider
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
});

/**
 * The owner's history: per day and per service, how many were booked, seen,
 * missed and cancelled, how many came in at the desk, and how long people
 * waited between their time (or arriving at the desk) and being called.
 * Days are Ethiopian-time calendar days. Numbers and strings only, so the
 * date middleware leaves the payload alone.
 */
router.get('/provider/history', auth, role('PROVIDER'), async (req: any, res) => {
    try {
        const days = Math.min(Math.max(parseInt(String(req.query.days ?? '30'), 10) || 30, 1), 365);
        const services = await Service.find({ providerUserId: req.user.id }).select('_id name').lean();
        if (services.length === 0) return res.json({ days: [], services: [], totals: null });

        const tz = 'Africa/Addis_Ababa';
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
        const from = new Date(new Date(`${today}T00:00:00.000+03:00`).getTime() - (days - 1) * 864e5).toISOString();
        const to = new Date(`${today}T23:59:59.999+03:00`).toISOString();

        const rows = await Appointment.aggregate([
            { $match: { serviceId: { $in: services.map(s => s._id) }, appointmentDate: { $gte: from, $lte: to } } },
            {
                $project: {
                    serviceId: 1,
                    status: 1,
                    walkIn: { $gt: ['$assistedByStaff', null] },
                    day: { $dateToString: { format: '%Y-%m-%d', date: { $dateFromString: { dateString: '$appointmentDate' } }, timezone: tz } },
                    // From their booked time, or from when the desk booked them if later
                    waitMin: {
                        $cond: [
                            { $gt: ['$calledAt', null] },
                            { $divide: [{ $subtract: ['$calledAt', { $max: [{ $dateFromString: { dateString: '$appointmentDate' } }, '$createdAt'] }] }, 60000] },
                            null,
                        ],
                    },
                },
            },
            {
                $group: {
                    _id: { day: '$day', serviceId: '$serviceId' },
                    total: { $sum: { $cond: [{ $eq: ['$status', 'CANCELLED'] }, 0, 1] } },
                    completed: { $sum: { $cond: [{ $eq: ['$status', 'COMPLETED'] }, 1, 0] } },
                    missed: { $sum: { $cond: [{ $in: ['$status', ['MISSED', 'MISSED_TIMEOUT', 'MISSED_EXPIRED']] }, 1, 0] } },
                    cancelled: { $sum: { $cond: [{ $eq: ['$status', 'CANCELLED'] }, 1, 0] } },
                    walkIns: { $sum: { $cond: [{ $and: ['$walkIn', { $ne: ['$status', 'CANCELLED'] }] }, 1, 0] } },
                    // Negative means called early (a desk booking ahead of its slot)
                    waitSum: { $sum: { $cond: [{ $gt: ['$waitMin', 0] }, '$waitMin', 0] } },
                    waitCount: { $sum: { $cond: [{ $ne: ['$waitMin', null] }, 1, 0] } },
                },
            },
        ]);

        const names = new Map(services.map(s => [String(s._id), s.name]));
        type Acc = { total: number; completed: number; missed: number; cancelled: number; walkIns: number; waitSum: number; waitCount: number };
        const empty = (): Acc => ({ total: 0, completed: 0, missed: 0, cancelled: 0, walkIns: 0, waitSum: 0, waitCount: 0 });
        const add = (acc: Acc, r: Acc) => { for (const k of Object.keys(acc) as (keyof Acc)[]) acc[k] += r[k]; };
        const out = ({ waitSum, waitCount, ...rest }: Acc) => ({ ...rest, avgWaitMin: waitCount ? Math.round(waitSum / waitCount) : null });

        const byDay = new Map<string, Acc>();
        const byService = new Map<string, Acc>();
        const totals = empty();
        for (const r of rows) {
            const day = byDay.get(r._id.day) ?? empty(); add(day, r); byDay.set(r._id.day, day);
            const id = String(r._id.serviceId);
            const svc = byService.get(id) ?? empty(); add(svc, r); byService.set(id, svc);
            add(totals, r);
        }

        res.json({
            from: new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(from)),
            to: today,
            days: [...byDay.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([day, acc]) => ({ day, ...out(acc) })),
            services: [...byService.entries()].map(([id, acc]) => ({ serviceId: id, name: names.get(id) ?? '', ...out(acc) })).sort((a, b) => b.total - a.total),
            totals: out(totals),
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
});

export default router;
