import { Router } from 'express';
import { register, login, registerStaff, logout, quickRegister, requestOTP, verifyOTP, upgradeToOnline, resetPassword, changeOwnPassword } from '../controllers/auth.controller.js';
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
import { createLoginLimiter, createSmsLimiter, createSmsSourceLimiter } from '../middleware/rateLimit.js';
import { validate, userValidators, validators, businessUserValidators } from '../middleware/validation.js';
import { validateZod } from '../middleware/zodValidation.js';
import { userRegistrationSchema, userLoginSchema } from 'queue-validation-shared';
// TODO: Import businessUserRegistrationSchema from queue-validation-shared when available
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
// Sends an SMS, so it carries both SMS limits: one keyed on the number being
// messaged, one on the caller.
router.post('/request-otp',
    createSmsSourceLimiter(),
    createSmsLimiter(),
    validate([validators.ethiopianPhone]),
    requestOTP
);

router.post('/verify-otp',
    createLoginLimiter(),
    validate([
        validators.ethiopianPhone,
        body('otp').isLength({ min: 6, max: 6 }).withMessage('OTP must be 6 digits')
    ]),
    verifyOTP
);

// POST /auth/change-password - change your own password while signed in
router.post('/change-password',
    auth,
    validate([
        body('currentPassword').isString().notEmpty().withMessage('Current password is required'),
        body('password').isLength({ min: 4 }).withMessage('Password must be at least 4 characters')
    ]),
    changeOwnPassword
);

// POST /auth/reset-password - Set a new password using an OTP sent to the phone
router.post('/reset-password',
    createLoginLimiter(),
    validate([
        validators.ethiopianPhone,
        body('otp').isLength({ min: 6, max: 6 }).withMessage('OTP must be 6 digits'),
        body('password').isLength({ min: 4 }).withMessage('Password must be at least 4 characters')
    ]),
    resetPassword
);

// POST /auth/upgrade-to-online - Upgrade assisted user to online user
router.post('/upgrade-to-online',
    createLoginLimiter(),
    validate([
        validators.ethiopianPhone,
        body('otp').isLength({ min: 6, max: 6 }).withMessage('OTP must be 6 digits'),
        body('password').isLength({ min: 4 }).withMessage('Password must be at least 4 characters')
    ]),
    upgradeToOnline
);

router.post('/register/staff',
    auth,
    role('ADMIN'),
    validate(businessUserValidators.register),
    body('role').isIn(['STAFF', 'ADMIN']).withMessage('Role must be STAFF or ADMIN'),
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
