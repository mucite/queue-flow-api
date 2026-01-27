import request from 'supertest';
import app from '../src/app';
import User from '../src/models/User';
import Service from '../src/models/Service';
import Appointment from '../src/models/Appointment';
import WalletTransaction from '../src/models/WalletTransaction';
import { NO_SHOW_FEE, LAST_MINUTE_CANCEL_FEE, DEFAULT_BOOKING_FEE } from '../src/config/env';

describe('Wallet Debt System', () => {
    let adminToken: string;
    let userToken: string;
    let staffToken: string;
    let userId: string;
    let serviceId: string;

    beforeAll(async () => {
        // Create admin user
        const adminUser = await User.create({
            firstName: 'Admin',
            fatherName: 'Test',
            grandfatherName: 'User',
            phone: '0900000001',
            password: 'hashed_password',
            role: 'ADMIN',
            walletBalance: 1000,
            walletDebt: 0
        });
        adminToken = 'mock_admin_token';

        // Create staff user
        const staffUser = await User.create({
            firstName: 'Staff',
            fatherName: 'Test',
            grandfatherName: 'User',
            phone: '0900000002',
            password: 'hashed_password',
            role: 'STAFF',
            walletBalance: 500,
            walletDebt: 0,
            assignedSubCity: 'AddisKetema',
            assignedWoreda: 'Woreda01'
        });
        staffToken = 'mock_staff_token';

        // Create customer user
        const user = await User.create({
            firstName: 'Customer',
            fatherName: 'Test',
            grandfatherName: 'User',
            phone: '0900000003',
            password: 'hashed_password',
            role: 'CUSTOMER',
            walletBalance: 50,
            walletDebt: 0
        });
        userId = user._id.toString();
        userToken = 'mock_user_token';

        // Create service
        const service = await Service.create({
            name: 'Test Service',
            providerName: 'Test Provider',
            subCity: 'AddisKetema',
            woreda: 'Woreda01',
            bookingFee: DEFAULT_BOOKING_FEE,
            status: 'ACTIVE'
        });
        serviceId = service._id.toString();
    });

    afterEach(async () => {
        // Clean up appointments and transactions after each test
        await Appointment.deleteMany({});
        await WalletTransaction.deleteMany({});
    });

    describe('Booking with Debt', () => {
        test('Should block booking if user has debt', async () => {
            // Add debt to user
            await User.findByIdAndUpdate(userId, {
                walletBalance: 50,
                walletDebt: 25
            });

            const appointmentDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

            const response = await request(app)
                .post('/api/appointments')
                .set('Authorization', `Bearer ${userToken}`)
                .send({
                    serviceId,
                    appointmentDate
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toContain('outstanding debt');
            expect(response.body.message).toContain('25');
        });

        test('Should allow booking if debt is 0', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 50,
                walletDebt: 0
            });

            const appointmentDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

            const response = await request(app)
                .post('/api/appointments')
                .set('Authorization', `Bearer ${userToken}`)
                .send({
                    serviceId,
                    appointmentDate
                });

            expect(response.status).toBe(201);
            expect(response.body).toHaveProperty('_id');
            expect(response.body.bookingFeeStatus).toBe('PAID');
        });

        test('Should immediately charge booking fee', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 50,
                walletDebt: 0
            });

            const appointmentDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

            await request(app)
                .post('/api/appointments')
                .set('Authorization', `Bearer ${userToken}`)
                .send({
                    serviceId,
                    appointmentDate
                });

            const updatedUser = await User.findById(userId);
            expect(updatedUser?.walletBalance).toBe(50 - DEFAULT_BOOKING_FEE);

            const transaction = await WalletTransaction.findOne({
                userId,
                type: 'CHARGE',
                reason: 'BOOKING_FEE'
            });
            expect(transaction).toBeTruthy();
            expect(transaction?.amount).toBe(DEFAULT_BOOKING_FEE);
        });

        test('Should block booking with insufficient balance', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 10,
                walletDebt: 0
            });

            const appointmentDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

            const response = await request(app)
                .post('/api/appointments')
                .set('Authorization', `Bearer ${userToken}`)
                .send({
                    serviceId,
                    appointmentDate
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toContain('Insufficient balance');
        });
    });

    describe('Top-up with Debt', () => {
        test('Should pay debt first on top-up', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 10,
                walletDebt: 25
            });

            const response = await request(app)
                .post('/api/wallet/topup')
                .set('Authorization', `Bearer ${adminToken}`)
                .send({
                    userId,
                    amount: 50
                });

            expect(response.status).toBe(200);

            const updatedUser = await User.findById(userId);
            expect(updatedUser?.walletDebt).toBe(0);
            expect(updatedUser?.walletBalance).toBe(35); // 10 + (50 - 25)

            const debtTransaction = await WalletTransaction.findOne({
                userId,
                type: 'DEBT_PAYMENT'
            });
            expect(debtTransaction).toBeTruthy();
            expect(debtTransaction?.amount).toBe(25);
        });

        test('Should handle partial debt payment', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 10,
                walletDebt: 100
            });

            await request(app)
                .post('/api/wallet/topup')
                .set('Authorization', `Bearer ${adminToken}`)
                .send({
                    userId,
                    amount: 50
                });

            const updatedUser = await User.findById(userId);
            expect(updatedUser?.walletDebt).toBe(50); // 100 - 50
            expect(updatedUser?.walletBalance).toBe(10); // No change, all went to debt
        });

        test('Should add to balance when no debt', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 10,
                walletDebt: 0
            });

            await request(app)
                .post('/api/wallet/topup')
                .set('Authorization', `Bearer ${adminToken}`)
                .send({
                    userId,
                    amount: 50
                });

            const updatedUser = await User.findById(userId);
            expect(updatedUser?.walletDebt).toBe(0);
            expect(updatedUser?.walletBalance).toBe(60);
        });
    });

    describe('No-show Penalty', () => {
        test('Should add debt on no-show', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 50,
                walletDebt: 0
            });

            const appointmentDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

            const createResponse = await request(app)
                .post('/api/appointments')
                .set('Authorization', `Bearer ${userToken}`)
                .send({
                    serviceId,
                    appointmentDate
                });

            const appointmentId = createResponse.body._id;

            await request(app)
                .post(`/api/appointments/${appointmentId}/miss`)
                .set('Authorization', `Bearer ${staffToken}`);

            const updatedUser = await User.findById(userId);
            expect(updatedUser?.walletDebt).toBe(NO_SHOW_FEE);

            const debtTransaction = await WalletTransaction.findOne({
                userId,
                type: 'DEBT',
                reason: 'NO_SHOW_PENALTY'
            });
            expect(debtTransaction).toBeTruthy();
            expect(debtTransaction?.amount).toBe(NO_SHOW_FEE);
            expect(debtTransaction?.debtAmount).toBe(NO_SHOW_FEE);
        });

        test('Should block future bookings after no-show', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 50,
                walletDebt: NO_SHOW_FEE
            });

            const appointmentDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

            const response = await request(app)
                .post('/api/appointments')
                .set('Authorization', `Bearer ${userToken}`)
                .send({
                    serviceId,
                    appointmentDate
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toContain('outstanding debt');
        });
    });

    describe('Cancellation Flows', () => {
        test('Should add debt on late cancellation (<12 hours)', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 50,
                walletDebt: 0
            });

            // Create appointment 6 hours from now
            const appointmentDate = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();

            const createResponse = await request(app)
                .post('/api/appointments')
                .set('Authorization', `Bearer ${userToken}`)
                .send({
                    serviceId,
                    appointmentDate
                });

            const appointmentId = createResponse.body._id;

            await request(app)
                .delete(`/api/appointments/${appointmentId}`)
                .set('Authorization', `Bearer ${userToken}`);

            const updatedUser = await User.findById(userId);
            expect(updatedUser?.walletDebt).toBe(LAST_MINUTE_CANCEL_FEE);

            const debtTransaction = await WalletTransaction.findOne({
                userId,
                type: 'DEBT',
                reason: 'LATE_CANCEL_FEE'
            });
            expect(debtTransaction).toBeTruthy();
            expect(debtTransaction?.amount).toBe(LAST_MINUTE_CANCEL_FEE);
        });

        test('Should refund booking fee on early cancellation (>12 hours)', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 50,
                walletDebt: 0
            });

            // Create appointment 24 hours from now
            const appointmentDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

            const createResponse = await request(app)
                .post('/api/appointments')
                .set('Authorization', `Bearer ${userToken}`)
                .send({
                    serviceId,
                    appointmentDate
                });

            const appointmentId = createResponse.body._id;
            const balanceAfterBooking = 50 - DEFAULT_BOOKING_FEE;

            await request(app)
                .delete(`/api/appointments/${appointmentId}`)
                .set('Authorization', `Bearer ${userToken}`);

            const updatedUser = await User.findById(userId);
            expect(updatedUser?.walletBalance).toBe(50); // Refunded
            expect(updatedUser?.walletDebt).toBe(0);

            const refundTransaction = await WalletTransaction.findOne({
                userId,
                type: 'REFUND',
                reason: 'EARLY_CANCEL_REFUND'
            });
            expect(refundTransaction).toBeTruthy();
            expect(refundTransaction?.amount).toBe(DEFAULT_BOOKING_FEE);
        });
    });

    describe('Completion Flow', () => {
        test('Should not refund on completion (money already charged)', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 50,
                walletDebt: 0
            });

            const appointmentDate = new Date(Date.now() + 1 * 60 * 60 * 1000).toISOString();

            const createResponse = await request(app)
                .post('/api/appointments')
                .set('Authorization', `Bearer ${userToken}`)
                .send({
                    serviceId,
                    appointmentDate
                });

            const appointmentId = createResponse.body._id;
            const balanceAfterBooking = 50 - DEFAULT_BOOKING_FEE;

            await request(app)
                .post(`/api/appointments/${appointmentId}/complete`)
                .set('Authorization', `Bearer ${staffToken}`);

            const updatedUser = await User.findById(userId);
            expect(updatedUser?.walletBalance).toBe(balanceAfterBooking); // No change
            expect(updatedUser?.walletDebt).toBe(0);
        });
    });

    describe('Edge Cases', () => {
        test('Should handle exact debt coverage', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 10,
                walletDebt: 50
            });

            await request(app)
                .post('/api/wallet/topup')
                .set('Authorization', `Bearer ${adminToken}`)
                .send({
                    userId,
                    amount: 50
                });

            const updatedUser = await User.findById(userId);
            expect(updatedUser?.walletDebt).toBe(0);
            expect(updatedUser?.walletBalance).toBe(10);
        });

        test('Should allow any positive amount for top-up', async () => {
            await User.findByIdAndUpdate(userId, {
                walletBalance: 10,
                walletDebt: 0
            });

            const response = await request(app)
                .post('/api/wallet/topup-request')
                .set('Authorization', `Bearer ${userToken}`)
                .send({
                    amount: 1,
                    txId: 'TEST_TX_001'
                });

            expect(response.status).toBe(201);
        });

        test('Should reject zero or negative top-up', async () => {
            const response = await request(app)
                .post('/api/wallet/topup-request')
                .set('Authorization', `Bearer ${userToken}`)
                .send({
                    amount: 0,
                    txId: 'TEST_TX_002'
                });

            expect(response.status).toBe(400);
        });
    });
});