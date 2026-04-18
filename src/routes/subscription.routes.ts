import { Router } from 'express';
import { body } from 'express-validator';
import {
    listPublicTiers,
    getMySubscription,
    initializeSubscriptionPayment,
    chapaWebhook,
    checkSubscriptionPaymentStatus,
    cancelMySubscriptionAtPeriodEnd,
    requestRefund,
    scheduleMyTierChange,
    adminListSubscriptions,
    adminGrantTrial,
    adminRecordManualPayment,
    adminGetProviderSubscription,
} from '../controllers/subscription.controller.js';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import { validate, validators } from '../middleware/validation.js';

const router = Router();

router.get('/tiers', listPublicTiers);

router.post('/webhooks/chapa', chapaWebhook);

router.get('/me', auth, role('PROVIDER', 'ADMIN'), getMySubscription);

router.post('/initialize',
    auth,
    role('PROVIDER'),
    validate([
        body('tier').isIn(['STARTER', 'GROWTH', 'PRO']).withMessage('Invalid tier'),
        body('months').optional().isInt({ min: 1, max: 12 }).withMessage('months must be 1-12'),
    ]),
    initializeSubscriptionPayment
);

router.get('/payment/:paymentId',
    auth,
    role('PROVIDER', 'ADMIN'),
    validate([validators.mongoId('paymentId')]),
    checkSubscriptionPaymentStatus
);

router.post('/cancel-at-period-end', auth, role('PROVIDER'), cancelMySubscriptionAtPeriodEnd);

router.post('/request-refund', auth, role('PROVIDER'), requestRefund);

router.post('/schedule-tier-change',
    auth,
    role('PROVIDER'),
    validate([body('tier').isIn(['STARTER', 'GROWTH', 'PRO'])]),
    scheduleMyTierChange
);

router.get('/admin/all', auth, role('ADMIN'), adminListSubscriptions);

router.post('/admin/grant-trial',
    auth,
    role('ADMIN'),
    validate([
        body('providerId').isMongoId(),
        body('tier').isIn(['STARTER', 'GROWTH', 'PRO']),
        body('trialDays').optional().isInt({ min: 1, max: 365 }),
    ]),
    adminGrantTrial
);

router.post('/admin/manual-payment',
    auth,
    role('ADMIN'),
    validate([
        body('providerId').isMongoId(),
        body('tier').isIn(['STARTER', 'GROWTH', 'PRO']),
        body('months').optional().isInt({ min: 1, max: 12 }),
        body('amount').optional().isFloat({ min: 0 }),
        body('notes').optional().isString(),
    ]),
    adminRecordManualPayment
);

router.get('/admin/provider/:providerId',
    auth,
    role('ADMIN'),
    validate([validators.mongoId('providerId')]),
    adminGetProviderSubscription
);

export default router;
