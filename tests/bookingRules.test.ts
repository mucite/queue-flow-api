import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import User from '../src/models/User';
import Service from '../src/models/Service';

const signToken = (user: any) =>
    jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET!, { expiresIn: '1h' });

const createUser = async (overrides: Record<string, any> = {}) => {
    return User.create({
        firstName: 'Test',
        fatherName: 'User',
        grandfatherName: 'Account',
        phone: `09${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`,
        password: 'secret',
        role: 'CUSTOMER',
        walletBalance: 200,
        walletHold: 0,
        ...overrides
    });
};

describe('Appointment booking rules', () => {
    it('allows booking within available day and hours', async () => {
        const service = await Service.create({
            name: 'Service A',
            subCity: 'Bole',
            woreda: '01',
            providerName: 'Provider A',
            status: 'ACTIVE',
            slotInterval: 30,
            deskCount: 1,
            bookingFee: 0,
            availableDays: [1],
            startTime: '08:00',
            endTime: '12:00'
        });
        const user = await createUser();
        const token = signToken(user);

        const res = await request(app)
            .post('/api/appointments')
            .set('Authorization', `Bearer ${token}`)
            .send({
                serviceId: service._id.toString(),
                appointmentDate: '2025-01-06T09:00:00+03:00',
                providerName: service.providerName,
                subCity: service.subCity,
                woreda: service.woreda,
                slotInterval: service.slotInterval
            });

        expect(res.status).toBe(200);
        expect(res.body.serviceId).toBe(service._id.toString());
    });

    it('rejects booking outside available days', async () => {
        const service = await Service.create({
            name: 'Service B',
            subCity: 'Bole',
            woreda: '01',
            providerName: 'Provider B',
            status: 'ACTIVE',
            slotInterval: 30,
            deskCount: 1,
            bookingFee: 0,
            availableDays: [1],
            startTime: '08:00',
            endTime: '12:00'
        });
        const user = await createUser();
        const token = signToken(user);

        const res = await request(app)
            .post('/api/appointments')
            .set('Authorization', `Bearer ${token}`)
            .send({
                serviceId: service._id.toString(),
                appointmentDate: '2025-01-07T09:00:00+03:00',
                providerName: service.providerName,
                subCity: service.subCity,
                woreda: service.woreda,
                slotInterval: service.slotInterval
            });

        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/not available/i);
    });

    it('rejects booking outside service hours', async () => {
        const service = await Service.create({
            name: 'Service C',
            subCity: 'Bole',
            woreda: '01',
            providerName: 'Provider C',
            status: 'ACTIVE',
            slotInterval: 30,
            deskCount: 1,
            bookingFee: 0,
            availableDays: [1],
            startTime: '08:00',
            endTime: '12:00'
        });
        const user = await createUser();
        const token = signToken(user);

        const res = await request(app)
            .post('/api/appointments')
            .set('Authorization', `Bearer ${token}`)
            .send({
                serviceId: service._id.toString(),
                appointmentDate: '2025-01-06T18:00:00+03:00',
                providerName: service.providerName,
                subCity: service.subCity,
                woreda: service.woreda,
                slotInterval: service.slotInterval
            });

        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/outside service hours/i);
    });
});
