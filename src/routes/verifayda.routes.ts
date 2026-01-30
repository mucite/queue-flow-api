import { Router } from 'express';
import auth from '../middleware/auth.js';
import {
    handleFINAuth,
    completeRegistration,
    linkFINToAccount,
    getVerificationStatus
} from '../controllers/verifayda.controller.js';

const router = Router();

/**
 * @route   POST /api/verifayda/auth
 * @desc    Handle VeriFayda OIDC callback for Sign in/Register with FIN
 * @access  Public
 * @body    { code: string, code_verifier: string, state?: string }
 * @returns { action: 'login'|'register', token?, verifiedData? }
 */
router.post('/auth', handleFINAuth);

/**
 * @route   POST /api/verifayda/register
 * @desc    Complete registration after FIN verification
 * @access  Public
 * @body    { fin, password, firstName, fatherName, grandfatherName, phone, email?, profilePicture? }
 * @returns { token, user }
 */
router.post('/register', completeRegistration);

/**
 * @route   POST /api/verifayda/link
 * @desc    Link FIN to existing account (for users who registered without FIN)
 * @access  Private (authenticated users)
 * @body    { code: string, code_verifier: string }
 */
router.post('/link', auth, linkFINToAccount);

/**
 * @route   GET /api/verifayda/status
 * @desc    Get user's FIN verification status
 * @access  Private
 */
router.get('/status', auth, getVerificationStatus);

export default router;