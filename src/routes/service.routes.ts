import { Router } from 'express';
import {
    getServices,
    updateService,
    getMvpServices,
    getServiceCategories
} from '../controllers/service.controller.js';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import { validate, validators } from '../middleware/validation.js';
import { query, body } from 'express-validator';

const router = Router();

// Public/customer routes with query validation
router.get('/',
    auth,
    validate([
        query('showAll').optional().isBoolean().withMessage('showAll must be boolean'),
        query('category').optional().isString().withMessage('category must be string'),
        query('subCity').optional().isString().withMessage('subCity must be string'),
    ]),
    getServices
);

router.get('/mvp', auth, getMvpServices);
router.get('/categories', auth, getServiceCategories);

// Admin routes with validation
router.patch('/:id',
    auth,
    role('ADMIN'),
    validate([
        validators.mongoId('id'),
        body('name').optional().isString().isLength({ min: 3, max: 100 }).withMessage('Name must be 3-100 characters'),
        body('description').optional().isString().isLength({ max: 1000 }).withMessage('Description max 1000 characters'),
        body('status').optional().isIn(['PENDING', 'ACTIVE', 'DECLINED']).withMessage('Invalid status'),
        body('category').optional().isIn([
            'PASSPORT_IMMIGRATION',
            'TRANSPORT_VEHICLES',
            'CIVIL_REGISTRATION',
            'TAX_REVENUE',
            'MAJOR_HOSPITALS',
            'BUSINESS_TRADE',
            'BANKING_FINANCE',
            'EMBASSY_CONSULAR',
            'LEGAL_NOTARY',
            'LAND_PROPERTY',
            'BEAUTY_SALON',
            'OTHER',
        ]).withMessage('Invalid category'),
        body('slotInterval').optional().isInt({ min: 5, max: 120 }).withMessage('slotInterval must be 5-120 minutes'),
        body('deskCount').optional().isInt({ min: 1, max: 50 }).withMessage('deskCount must be 1-50'),
        body('bookingFee').optional().isFloat({ min: 0, max: 10000 }).withMessage('bookingFee must be 0-10000'),
    ]),
    updateService
);

export default router;
