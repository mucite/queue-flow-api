import { Router } from 'express';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import {
    assignProvider,
    listProviderRequests,
    approveProviderService,
    declineProviderService,
    getMe,
    updateMyProfile,
    listUsers,
    deactivateUser,
    activateUser,
    deleteUser,
    freezeProvider,
    unfreezeProvider,
    remindProviderInvoices,
    listSecurityEvents,
    checkPhoneExists
} from '../controllers/user.controller.js';
import { validate, validators } from '../middleware/validation.js';
import { body, query } from 'express-validator';

const router = Router();

// User profile routes
router.get('/me', auth, getMe);

// Check if phone number exists (for staff booking)
router.get('/check-phone',
    auth,
    role('STAFF', 'ADMIN'),
    validate([
        query('phone').notEmpty().withMessage('Phone number is required'),
    ]),
    checkPhoneExists
);

router.patch('/me/profile',
    auth,
    validate([
        body('firstName').optional().isString().isLength({ min: 2, max: 50 }).withMessage('firstName: 2-50 characters'),
        body('fatherName').optional().isString().isLength({ min: 2, max: 50 }).withMessage('fatherName: 2-50 characters'),
        body('grandfatherName').optional().isString().isLength({ min: 2, max: 50 }).withMessage('grandfatherName: 2-50 characters'),
        body('email').optional().isEmail().normalizeEmail().withMessage('Invalid email'),
        body('address').optional().isString().isLength({ max: 200 }).withMessage('address max 200 characters'),
        body('buildingName').optional().isString().isLength({ max: 100 }).withMessage('buildingName max 100 characters'),
    ]),
    updateMyProfile
);

// Admin provider management
router.patch('/:id/assign-provider',
    auth,
    role('ADMIN'),
    validate([
        validators.mongoId('id'),
        body('role').isIn(['PROVIDER']).withMessage('Can only assign PROVIDER role'),
    ]),
    assignProvider
);

router.get('/providers/requests',
    auth,
    role('ADMIN'),
    listProviderRequests
);

router.patch('/providers/services/:id/approve',
    auth,
    role('ADMIN'),
    validate([validators.mongoId('id')]),
    approveProviderService
);

router.patch('/providers/services/:id/decline',
    auth,
    role('ADMIN'),
    validate([
        validators.mongoId('id'),
        body('reason').isString().isLength({ min: 10, max: 500 }).withMessage('Decline reason required (10-500 chars)'),
    ]),
    declineProviderService
);

// Admin user management
router.get('/',
    auth,
    role('ADMIN'),
    validate([
        query('q').optional().isString().withMessage('Search query must be string'),
        query('role').optional().isIn(['ADMIN', 'PROVIDER', 'STAFF', 'CUSTOMER']).withMessage('Invalid role'),
        query('status').optional().isIn(['ACTIVE', 'DEACTIVATED', 'FROZEN']).withMessage('Invalid status'),
        ...validators.pagination,
    ]),
    listUsers
);

router.patch('/:id/deactivate',
    auth,
    role('ADMIN'),
    validate([validators.mongoId('id')]),
    deactivateUser
);

router.patch('/:id/activate',
    auth,
    role('ADMIN'),
    validate([validators.mongoId('id')]),
    activateUser
);

router.delete('/:id',
    auth,
    role('ADMIN'),
    validate([
        validators.mongoId('id'),
        body('reason').optional().isString().isLength({ max: 500 }).withMessage('Delete reason max 500 characters'),
    ]),
    deleteUser
);

// Provider-specific admin operations
router.patch('/providers/:id/freeze',
    auth,
    role('ADMIN'),
    validate([
        validators.mongoId('id'),
        body('reason').isString().isLength({ min: 10, max: 500 }).withMessage('Freeze reason required (10-500 chars)'),
    ]),
    freezeProvider
);

router.patch('/providers/:id/unfreeze',
    auth,
    role('ADMIN'),
    validate([validators.mongoId('id')]),
    unfreezeProvider
);

router.post('/providers/:id/remind-invoices',
    auth,
    role('ADMIN'),
    validate([validators.mongoId('id')]),
    remindProviderInvoices
);

// Security events
router.get('/security-events',
    auth,
    role('ADMIN'),
    validate([
        query('type').optional().isString().withMessage('Event type must be string'),
        query('userRole').optional().isIn(['ADMIN', 'PROVIDER', 'STAFF', 'CUSTOMER']).withMessage('Invalid user role'),
        ...validators.pagination,
    ]),
    listSecurityEvents
);

export default router;
