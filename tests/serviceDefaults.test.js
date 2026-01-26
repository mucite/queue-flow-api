"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const supertest_1 = __importDefault(require("supertest"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const app_1 = __importDefault(require("../src/app"));
const User_1 = __importDefault(require("../src/models/User"));
const signToken = (user) => jsonwebtoken_1.default.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
describe('Service defaults', () => {
    it('defaults to Mon-Sat and standard hours when omitted', async () => {
        const provider = await User_1.default.create({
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
        const res = await (0, supertest_1.default)(app_1.default)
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
