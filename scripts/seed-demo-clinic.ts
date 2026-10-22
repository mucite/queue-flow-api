/**
 * A complete demo clinic for local testing: card room, doctors, lab and
 * pharmacy, a receptionist and a lab technician, an active subscription and
 * two weeks of past visits for the reports.
 *
 *   MONGO_URI=mongodb://localhost:27099/qftest npm run demo:clinic
 *
 * Wipes the database it points at, so it refuses anything that is not local.
 */
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import User from '../src/models/User.js';
import Service from '../src/models/Service.js';
import Subscription from '../src/models/Subscription.js';
import Appointment from '../src/models/Appointment.js';

const uri = process.env.MONGO_URI ?? '';
if (!/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri)) {
    console.error('Refusing to seed: MONGO_URI must be a local database (it is wiped).');
    process.exit(1);
}

const PASSWORD = 'Demo-Clinic-1!';

(async () => {
    await mongoose.connect(uri);
    await mongoose.connection.db!.dropDatabase();
    const hash = await bcrypt.hash(PASSWORD, 10);

    const owner = await User.create({ firstName: 'Demo', fatherName: 'Owner', phone: '0911000001', password: hash, role: 'PROVIDER', phoneVerified: true });
    const base = {
        providerUserId: owner._id, providerName: 'Demo Clinic', category: 'HEALTH', status: 'ACTIVE',
        subCity: 'Kirkos', area: 'Kazanchis', availableDays: [0, 1, 2, 3, 4, 5, 6], startTime: '00:30', endTime: '23:30', slotInterval: 15,
    };
    const card = await Service.create({ ...base, name: 'Card room / Triage', publicSlug: 'demo-card-room', deskCount: 2, deskLabels: ['Window 1', 'Window 2'] });
    const opd = await Service.create({ ...base, name: 'Doctor (OPD)', publicSlug: 'demo-opd', deskCount: 3, deskLabels: ['Room 1', 'Room 2', 'Room 3'], maxOnlinePerDay: 5 });
    const lab = await Service.create({ ...base, name: 'Laboratory', publicSlug: 'demo-lab', deskCount: 1 });
    const pharmacy = await Service.create({ ...base, name: 'Pharmacy', publicSlug: 'demo-pharmacy', deskCount: 1 });

    const reception = await User.create({ firstName: 'Card', fatherName: 'Room', phone: '0911000002', password: hash, role: 'STAFF', phoneVerified: true, assignedServiceIds: [card._id, opd._id] });
    await User.create({ firstName: 'Lab', fatherName: 'Tech', phone: '0911000003', password: hash, role: 'STAFF', phoneVerified: true, assignedServiceIds: [lab._id, pharmacy._id] });
    const now = new Date();
    await Subscription.create({ providerId: owner._id, tier: 'GROWTH', status: 'ACTIVE', currentPeriodStart: now, currentPeriodEnd: new Date(now.getTime() + 30 * 864e5) });

    // Past visits, so Reports has something to show
    const patients = await User.insertMany(Array.from({ length: 6 }, (_, i) => ({
        firstName: `Patient${i + 1}`, fatherName: 'Demo', phone: `09220000${String(i + 10).padStart(2, '0')}`, role: 'CUSTOMER',
    })));
    const statuses = ['COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED', 'MISSED_TIMEOUT', 'CANCELLED'] as const;
    const history = [];
    for (let d = 1; d <= 14; d++) {
        for (let k = 0; k < 6; k++) {
            const at = new Date(now.getTime() - d * 864e5);
            at.setUTCHours(6 + k, 0, 0, 0); // 09:00-14:00 in Addis
            const status = statuses[(d + k) % statuses.length];
            history.push({
                userId: patients[k]._id, serviceId: [card, opd, lab][k % 3]._id, appointmentDate: at.toISOString(),
                queueNumber: k + 1, status, providerName: 'Demo Clinic', createdAt: new Date(at.getTime() - 3600e3),
                ...(k % 2 === 0 && { assistedByStaff: reception._id }),
                ...(status === 'COMPLETED' && { calledAt: new Date(at.getTime() + (10 + ((d * 7 + k * 3) % 40)) * 60e3) }),
            });
        }
    }
    await Appointment.insertMany(history);

    console.log(JSON.stringify({
        password: PASSWORD,
        owner: '0911000001 (PROVIDER, asks to set up 2FA on first login)',
        reception: '0911000002 (STAFF: Card room + Doctor)',
        lab: '0911000003 (STAFF: Laboratory + Pharmacy)',
        services: { card: card._id, opd: opd._id, lab: lab._id, pharmacy: pharmacy._id },
        tv: 'http://localhost:5173/display/demo-card-room?kiosk=1',
    }, null, 2));
    await mongoose.disconnect();
})();
