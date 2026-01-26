"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const supertest_1 = __importDefault(require("supertest"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const app_1 = __importDefault(require("../src/app"));
const User_1 = __importDefault(require("../src/models/User"));
const Service_1 = __importDefault(require("../src/models/Service"));
const signToken = (user) => jsonwebtoken_1.default.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
const createUser = async (overrides = {}) => {
    return User_1.default.create({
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
        const service = await Service_1.default.create({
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
        const res = await (0, supertest_1.default)(app_1.default)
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
        const service = await Service_1.default.create({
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
        const res = await (0, supertest_1.default)(app_1.default)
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
        const service = await Service_1.default.create({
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
        const res = await (0, supertest_1.default)(app_1.default)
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
