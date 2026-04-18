import { Router } from 'express';
import { body } from 'express-validator';
import {
    getMyPolicy,
    updateMyPolicy,
    listMyNoShowRecords,
    forgiveRecord,
    listMyBlocks,
    liftBlockById,
    manualBlockCustomer,
} from '../controllers/noShow.controller.js';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import { validate, validators } from '../middleware/validation.js';

const router = Router();

router.get('/policy', auth, role('PROVIDER', 'STAFF', 'ADMIN'), getMyPolicy);

router.put('/policy',
    auth,
    role('PROVIDER', 'ADMIN'),
    validate([
        body('graceMinutes').optional().isInt({ min: 0, max: 240 }),
        body('warnAtCount').optional().isInt({ min: 1, max: 20 }),
        body('blockAtCount').optional().isInt({ min: 1, max: 20 }),
        body('blockDurationDays').optional().isInt({ min: 1, max: 365 }),
        body('rollingWindowDays').optional().isInt({ min: 1, max: 365 }),
        body('sendSmsWarning').optional().isBoolean(),
        body('enabled').optional().isBoolean(),
    ]),
    updateMyPolicy
);

router.get('/records', auth, role('PROVIDER', 'STAFF', 'ADMIN'), listMyNoShowRecords);

router.patch('/records/:recordId/forgive',
    auth,
    role('PROVIDER', 'STAFF', 'ADMIN'),
    validate([validators.mongoId('recordId')]),
    forgiveRecord
);

router.get('/blocks', auth, role('PROVIDER', 'STAFF', 'ADMIN'), listMyBlocks);

router.patch('/blocks/:blockId/lift',
    auth,
    role('PROVIDER', 'STAFF', 'ADMIN'),
    validate([validators.mongoId('blockId')]),
    liftBlockById
);

router.post('/blocks',
    auth,
    role('PROVIDER', 'ADMIN'),
    validate([
        body('customerId').isMongoId(),
        body('blockDurationDays').optional().isInt({ min: 1, max: 365 }),
        body('reason').optional().isString(),
    ]),
    manualBlockCustomer
);

export default router;
