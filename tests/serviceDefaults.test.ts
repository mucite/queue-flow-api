import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import User from '../src/models/User';

const signToken = (user: any) =>
    jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET!, { expiresIn: '1h' });

describe('Service defaults', () => {
    it('defaults to Mon-Sat and standard hours when omitted', async () => {
        const provider = await User.create({
            firstName: 'Provider',
            fatherName: 'Owner',
            grandfatherName: 'Account',
            phone: '0912345678',
            password: 'secret',
            role: 'PROVIDER',
            businessName: 'Provider Biz',
            providerSubCity: 'Bole',
            providerWoreda: '01'
        });
        const token = signToken(provider);

        const res = await request(app)
            .post('/api/providers/me/services')
            .set('Authorization', `Bearer ${token}`)
            .send({
                name: 'Default Service',
                deskCount: 1,
                slotInterval: 30,
                address: 'Main Street'
            });

        expect(res.status).toBe(201);
        expect(res.body.availableDays).toEqual([1, 2, 3, 4, 5, 6]);
        expect(res.body.startTime).toBe('08:00');
        expect(res.body.endTime).toBe('17:00');
    });
});
