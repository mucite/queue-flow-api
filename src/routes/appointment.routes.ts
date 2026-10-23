import { Router } from 'express';
import { createAppointment, todayAppointments, serveAppointment, markArrived, holdAppointment, requeueAppointment, completeAppointment, getAllAppointments, missAppointment, reactivateAppointment, releaseAppointment, cancelAppointment, getAvailability, staffAssistedBooking, updateAppointmentDetails, getTransferTargets, transferAppointment, sentOnToday, bookFollowUp } from '../controllers/appointment.controller.js';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import { validate, validators } from '../middleware/validation.js';
import { requireTurnstile } from '../utils/turnstile.js';
import { body, query } from 'express-validator';

const router = Router();

// POST /appointments/staff-assisted - Staff books appointment for citizen (no payment)
router.post('/staff-assisted',
    auth,
    role('STAFF', 'ADMIN', 'PROVIDER'),
    validate([
        body('noPhone').optional().isBoolean(),
        body('citizenPhone')
            .if((_value: unknown, { req }: any) => req.body.noPhone !== true)
            .matches(/^0[79]\d{8}$/)
            .withMessage('Invalid Ethiopian phone number. Format: 09xxxxxxxx or 07xxxxxxxx'),
        body('citizenFirstName').optional().isString().trim(),
        body('citizenFatherName').optional().isString().trim(),
        body('serviceId').isMongoId().withMessage('Invalid service ID'),
        body('appointmentDate').isISO8601().withMessage('Invalid appointment date'),
        body('appointmentTime').matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/).withMessage('Time must be in HH:MM format'),
        body('notes').optional().isString().trim(),
        body('needsAssistance').optional().isBoolean(),
        body('patientName').optional({ values: 'null' }).isString().isLength({ max: 80 }),
        body('cardNumber').optional({ values: 'null' }).isString().isLength({ max: 40 }),
        body('priority').optional({ values: 'null' }).isIn(['ELDERLY', 'PREGNANT', 'DISABILITY', 'EMERGENCY']),
    ]),
    staffAssistedBooking
);

// POST /appointments - Create appointment (direct booking, no customer payment)
router.post('/',
    auth,
    role('CUSTOMER'),
    // Web booking page only; Telegram books through /telegram/book
    requireTurnstile(),
    validate([
        body('serviceId').isMongoId().withMessage('Invalid service ID'),
        body('appointmentDate').isISO8601().withMessage('Invalid appointment date'),
        body('patientName').optional({ values: 'null' }).isString().isLength({ max: 80 }),
    ]),
    createAppointment
);

// GET /appointments - Get all appointments with pagination validation
router.get('/',
    auth,
    validate([
        ...validators.pagination,
        query('status')
            .optional()
            .custom((value) => {
                // Support comma-separated status values
                const statuses = String(value).split(',').map(s => s.trim()).filter(Boolean);
                const validStatuses = ['SCHEDULED', 'WAITING', 'SERVING', 'COMPLETED', 'MISSED', 'CANCELLED', 'MISSED_TIMEOUT', 'MISSED_EXPIRED'];
                const allValid = statuses.every(s => validStatuses.includes(s));
                if (!allValid) {
                    throw new Error('Invalid status value(s). Must be one or more of: WAITING, SERVING, COMPLETED, MISSED, CANCELLED, MISSED_TIMEOUT, MISSED_EXPIRED');
                }
                return true;
            }),
        query('activeOnly').optional().isBoolean(),
        query('startDate').optional().isISO8601().withMessage('Invalid startDate format'),
        query('endDate').optional().isISO8601().withMessage('Invalid endDate format'),
        query('q').optional().isString().isLength({ max: 60 }).withMessage('Search is too long'),
    ]),
    getAllAppointments
);

// GET /appointments/availability - Get availability
router.get('/availability', auth, getAvailability);

// GET /appointments/transfer-targets - Services a ticket can be sent on to
router.get('/transfer-targets',
    auth,
    role('STAFF', 'PROVIDER'),
    getTransferTargets
);

// POST /appointments/:id/follow-up - The doctor books the patient's next visit
router.post('/:id/follow-up',
    auth,
    role('STAFF', 'PROVIDER'),
    validate([
        body('date').isString().matches(/^\d{4}-\d{2}-\d{2}$/),
        body('time').optional({ values: 'falsy' }).matches(/^\d{2}:\d{2}$/),
        body('serviceId').optional({ values: 'falsy' }).isMongoId(),
    ]),
    bookFollowUp
);

// GET /appointments/sent-on - Patients this staff member sent to other rooms today
router.get('/sent-on',
    auth,
    role('STAFF', 'PROVIDER'),
    sentOnToday
);

// GET /appointments/today - Get today's appointments with date validation
router.get('/today',
    auth,
    validate([
        query('date').optional().isISO8601().withMessage('Invalid date format'),
    ]),
    todayAppointments
);

// PATCH /appointments/:id/cancel - Cancel appointment
router.patch('/:id/cancel',
    auth,
    role('CUSTOMER'),
    validate([validators.mongoId('id')]),
    cancelAppointment
);

// PATCH /appointments/:id/serve - Serve appointment
router.patch('/:id/serve',
    auth,
    role('STAFF', 'PROVIDER'),
    validate([
        validators.mongoId('id'),
        body('deskNumber').optional({ values: 'null' }).isInt({ min: 1, max: 99 }).withMessage('deskNumber must be a positive number'),
    ]),
    serveAppointment
);

// PATCH /appointments/:id/arrived - The called customer came up
router.patch('/:id/arrived',
    auth,
    role('STAFF', 'PROVIDER'),
    validate([validators.mongoId('id')]),
    markArrived
);

// PATCH /appointments/:id/hold - Stepped away (e.g. for a test), call back later
router.patch('/:id/hold',
    auth,
    role('STAFF', 'PROVIDER'),
    validate([validators.mongoId('id')]),
    holdAppointment
);

// PATCH /appointments/:id/requeue - Requeue appointment
router.patch('/:id/requeue',
    auth,
    role('STAFF', 'PROVIDER'),
    validate([validators.mongoId('id')]),
    requeueAppointment
);

// PATCH /appointments/:id/details - Card number, priority, patient name
router.patch('/:id/details',
    auth,
    role('STAFF', 'PROVIDER'),
    validate([
        validators.mongoId('id'),
        body('priority').optional({ values: 'null' }).custom(v => v === '' || ['ELDERLY', 'PREGNANT', 'DISABILITY', 'EMERGENCY'].includes(v)),
        body('cardNumber').optional({ values: 'null' }).isString().isLength({ max: 40 }),
        body('patientName').optional({ values: 'null' }).isString().isLength({ max: 80 }),
    ]),
    updateAppointmentDetails
);

// PATCH /appointments/:id/transfer - Send on to another service of the business
router.patch('/:id/transfer',
    auth,
    role('STAFF', 'PROVIDER'),
    validate([
        validators.mongoId('id'),
        body('serviceId').isMongoId().withMessage('Invalid service ID'),
    ]),
    transferAppointment
);

// PATCH /appointments/:id/complete - Complete appointment
router.patch('/:id/complete',
    auth,
    role('STAFF', 'PROVIDER'),
    validate([validators.mongoId('id')]),
    completeAppointment
);

// PATCH /appointments/:id/miss - Mark appointment as missed
router.patch('/:id/miss',
    auth,
    role('STAFF', 'PROVIDER'),
    validate([validators.mongoId('id')]),
    missAppointment
);

// PATCH /appointments/:id/reactivate - Undo no-show / bring back MISSED or MISSED_TIMEOUT to WAITING
router.patch('/:id/reactivate',
    auth,
    role('STAFF', 'PROVIDER'),
    validate([
        validators.mongoId('id'),
        body('reason').optional().isString().trim(),
    ]),
    reactivateAppointment
);

// PATCH /appointments/:id/release - Release appointment
router.patch('/:id/release',
    auth,
    role('STAFF', 'PROVIDER', 'ADMIN'),
    validate([validators.mongoId('id')]),
    releaseAppointment
);

export default router;
