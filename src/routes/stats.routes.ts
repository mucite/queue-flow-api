import { Router } from 'express';
import Appointment from '../models/Appointment';
import auth from '../middleware/auth';
import role from '../middleware/role';
import User from '../models/User';
import Service from '../models/Service';
const router = Router();

router.get('/daily', auth, role('ADMIN'), async (req,res)=>{
    const [total, completed] = await Promise.all([
        Appointment.countDocuments(),
        Appointment.countDocuments({ status:'COMPLETED' })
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
            status: { $in: ['WAITING', 'SERVING'] }
        });

        const providerAgg = await Appointment.aggregate([
            { $match: appointmentQuery },
            {
                $group: {
                    _id: '$serviceId',
                    total: { $sum: 1 },
                    completed: { $sum: { $cond: [{ $eq: ['$status', 'COMPLETED'] }, 1, 0] } },
                    cancelled: { $sum: { $cond: [{ $eq: ['$status', 'CANCELLED'] }, 1, 0] } },
                    missed: { $sum: { $cond: [{ $eq: ['$status', 'MISSED'] }, 1, 0] } },
                    pending: { $sum: { $cond: [{ $in: ['$status', ['WAITING', 'SERVING']] }, 1, 0] } }
                }
            }
        ]);

        const providerIds = providerAgg.map(p => p._id);
        const services = await Service.find({ _id: { $in: providerIds } }).select('name providerName subCity woreda');
        const serviceMap = new Map(services.map(s => [s._id.toString(), s]));

        const perProvider = providerAgg.map(p => {
            const service = serviceMap.get(String(p._id));
            return {
                serviceId: p._id,
                serviceName: service?.name || 'N/A',
                providerName: service?.providerName || 'N/A',
                subCity: service?.subCity || '',
                woreda: service?.woreda || '',
                total: p.total,
                completed: p.completed,
                pending: p.pending,
                cancelled: p.cancelled,
                missed: p.missed
            };
        });

        res.json({
            totals: { total, completed, pending, cancelled, missed },
            perProvider
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
});

export default router;
