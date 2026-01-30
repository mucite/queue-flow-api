import { Router } from 'express';
import { register, login, registerStaff, logout } from '../controllers/auth.controller.js';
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
const router = Router();

// Standard authentication routes
router.post('/register', register);
router.post('/login', createLoginLimiter(), login);
router.post('/logout', logout);
router.post('/register/staff', auth, role('ADMIN'), registerStaff);

// Two-Factor Authentication routes
router.post('/business-login', createLoginLimiter(), adminLogin); // Step 1: Password auth (for ADMIN, STAFF, PROVIDER)
router.post('/setup-2fa', setup2FA); // Step 2: Generate QR code (first-time)
router.post('/verify-2fa-setup', verify2FASetup); // Step 3: Verify setup code (first-time)
router.post('/verify-totp', verifyTOTP); // Step 3: Verify code (regular login)
router.post('/use-backup-code', useBackupCode); // Optional: Backup code recovery
router.post('/admin/reset-2fa', auth, role('ADMIN'), adminReset2FA); // Admin only: Reset user 2FA

export default router;
