import { Router } from 'express';
import { register, login, registerStaff, logout, quickRegister, requestOTP, verifyOTP, upgradeToOnline } from '../controllers/auth.controller.js';
import {
    adminLogin,
    setup2FA,
    verify2FASetup,
    verifyTOTP,
    useBackupCode,
    adminReset2FA
} from '../controllers/twoFactor.controller.js';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import { createLoginLimiter } from '../middleware/rateLimit.js';
import { validate, userValidators, validators } from '../middleware/validation.js';
import { validateZod } from '../middleware/zodValidation.js';
import { userRegistrationSchema, userLoginSchema } from 'queue-validation-shared';
import { body } from 'express-validator';

const router = Router();

// Standard authentication routes with Zod validation (shared with frontend)
router.post('/register',
    validateZod(userRegistrationSchema),
    register
);

router.post('/login',
    createLoginLimiter(),
    validateZod(userLoginSchema),
    login
);

router.post('/logout', logout);

// Quick Register - Clean Entry (3 fields only)
router.post('/quick-register',
    validate([
        validators.ethiopianPhone,
        validators.string('firstName', 2, 50),
        validators.string('fatherName', 2, 50)
    ]),
    quickRegister
);

// OTP Verification
router.post('/request-otp',
    validate([validators.ethiopianPhone]),
    requestOTP
);

router.post('/verify-otp',
    validate([
        validators.ethiopianPhone,
        body('otp').isLength({ min: 6, max: 6 }).withMessage('OTP must be 6 digits')
    ]),
    verifyOTP
);

// POST /auth/upgrade-to-online - Upgrade assisted user to online user
router.post('/upgrade-to-online',
    validate([
        validators.ethiopianPhone,
        body('otp').isLength({ min: 6, max: 6 }).withMessage('OTP must be 6 digits'),
        body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters')
    ]),
    upgradeToOnline
);

router.post('/register/staff',
    auth,
    role('ADMIN'),
    validate([
        validators.string('firstName', 2, 50),
        validators.string('fatherName', 2, 50),
        validators.ethiopianPhone,
        body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
        body('role').isIn(['STAFF', 'ADMIN']).withMessage('Role must be STAFF or ADMIN'),
    ]),
    registerStaff
);

// Two-Factor Authentication routes with validation
router.post('/business-login',
    createLoginLimiter(),
    validate([
        validators.ethiopianPhone,
        body('password').notEmpty().withMessage('Password is required'),
    ]),
    adminLogin
);

router.post('/setup-2fa',
    validate([
        body('tempToken').notEmpty().withMessage('Temporary token is required'),
    ]),
    setup2FA
);

router.post('/verify-2fa-setup',
    validate([
        body('tempToken').notEmpty().withMessage('Temporary token is required'),
        body('code').isLength({ min: 6, max: 6 }).withMessage('Code must be 6 digits'),
    ]),
    verify2FASetup
);

router.post('/verify-totp',
    validate([
        body('tempToken').notEmpty().withMessage('Temporary token is required'),
        body('code').isLength({ min: 6, max: 6 }).withMessage('Code must be 6 digits'),
    ]),
    verifyTOTP
);

router.post('/use-backup-code',
    validate([
        body('tempToken').notEmpty().withMessage('Temporary token is required'),
        body('backupCode').notEmpty().withMessage('Backup code is required'),
    ]),
    useBackupCode
);

router.post('/admin/reset-2fa',
    auth,
    role('ADMIN'),
    validate([
        body('userId').isMongoId().withMessage('Invalid user ID'),
    ]),
    adminReset2FA
);

export default router;
