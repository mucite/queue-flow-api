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

export default router;
