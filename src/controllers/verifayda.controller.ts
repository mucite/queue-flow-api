import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { exchangeCodeForToken, fetchUserInfo } from '../services/verifayda.service.js';
import User from '../models/User.js';
import { logAudit, getClientIp } from '../utils/audit.js';
import { JWT_SECRET } from '../config/env.js';

interface AuthRequest extends Request {
    user?: any;
}

/**
 * Handle VeriFayda OIDC callback for Sign in/Register with FIN
 *
 * Flow:
 * 1. Exchange code for user info from VeriFayda
 * 2. Check if FIN exists in database
 *    - If exists: Return user data (for auto-login)
 *    - If new: Return verified data (for registration with password)
 */
export const handleFINAuth = async (req: Request, res: Response) => {
    try {
        const { code, code_verifier, state } = req.body;

        if (!code) {
            return res.status(400).json({ message: 'Missing authorization code' });
        }

        if (!code_verifier) {
            return res.status(400).json({ message: 'Missing code verifier' });
        }

        console.log('[VeriFayda] Processing FIN authentication...');

        // Step 1: Exchange code for access token
        const tokenResponse = await exchangeCodeForToken(code, code_verifier);

        // Step 2: Fetch verified user information from VeriFayda
        const userInfo = await fetchUserInfo(tokenResponse.access_token);

        if (!userInfo.sub) {
            return res.status(400).json({ message: 'FIN number not found in VeriFayda response' });
        }

        console.log('[VeriFayda] FIN received:', userInfo.sub);

        // Step 3: Check if user with this FIN already exists
        const existingUser = await User.findOne({ fin: userInfo.sub });

        if (existingUser) {
            // ✅ User exists → Auto-login flow
            console.log('[VeriFayda] Existing user found, generating token...');

            // Generate JWT token for auto-login
            const token = jwt.sign(
                { id: existingUser._id, role: existingUser.role },
                JWT_SECRET,
                { expiresIn: '7d' }
            );

            // Log audit event
            await logAudit({
                userId: existingUser._id,
                action: 'FIN_LOGIN',
                details: {
                    fin: userInfo.sub,
                    method: 'VERIFAYDA_OIDC'
                },
                ip: getClientIp(req),
                userAgent: req.get('user-agent')
            });

            return res.json({
                action: 'login',
                token,
                user: {
                    id: existingUser._id,
                    fin: existingUser.fin,
                    firstName: existingUser.firstName,
                    fatherName: existingUser.fatherName,
                    grandfatherName: existingUser.grandfatherName,
                    email: existingUser.email,
                    phone: existingUser.phone,
                    profilePicture: existingUser.profilePicture,
                    role: existingUser.role
                },
                message: 'Login successful'
            });
        } else {
            // ✅ New user → Return verified data for registration
            console.log('[VeriFayda] New FIN, preparing registration data...');

            // Parse name from VeriFayda (format: "FirstName FatherName GrandfatherName")
            const nameParts = (userInfo.name || '').trim().split(/\s+/);
            const firstName = nameParts[0] || '';
            const fatherName = nameParts[1] || '';
            const grandfatherName = nameParts[2] || '';

            // Log audit event
            await logAudit({
                userId: null as any,
                action: 'FIN_REGISTRATION_INITIATED',
                details: {
                    fin: userInfo.sub,
                    method: 'VERIFAYDA_OIDC'
                },
                ip: getClientIp(req),
                userAgent: req.get('user-agent')
            });

            return res.json({
                action: 'register',
                verifiedData: {
                    fin: userInfo.sub,
                    firstName,
                    fatherName,
                    grandfatherName,
                    email: userInfo.email || '',
                    phone: userInfo.phone_number || '',
                    profilePicture: userInfo.picture || '',
                    // Additional data for display (optional)
                    gender: userInfo.gender,
                    birthdate: userInfo.birthdate,
                    nationality: userInfo.nationality,
                    address: userInfo.address
                },
                message: 'FIN verified. Please set a password to complete registration.'
            });
        }
    } catch (error: any) {
        console.error('[VeriFayda] Auth error:', error.message);

        // Log failed attempt
        await logAudit({
            userId: null as any,
            action: 'FIN_AUTH_FAILED',
            details: {
                error: error.message
            },
            ip: getClientIp(req),
            userAgent: req.get('user-agent')
        });

        res.status(500).json({
            message: error.message || 'FIN authentication failed',
            error: process.env.NODE_ENV === 'development' ? error.message : undefined
        });
    }
};

/**
 * Complete registration after FIN verification
 * User has verified their FIN, now they just need to set a password
 */
export const completeRegistration = async (req: Request, res: Response) => {
    try {
        const { fin, password, firstName, fatherName, grandfatherName, phone, email, profilePicture } = req.body;

        // Validate required fields
        if (!fin || !password || !firstName || !fatherName || !grandfatherName || !phone) {
            return res.status(400).json({ message: 'Missing required fields' });
        }

        // Check if FIN is already registered (prevent race condition)
        const existingUser = await User.findOne({ fin });
        if (existingUser) {
            return res.status(409).json({ message: 'This FIN is already registered. Please login instead.' });
        }

        // Check if phone is already used
        const existingPhone = await User.findOne({ phone });
        if (existingPhone) {
            return res.status(409).json({ message: 'This phone number is already registered' });
        }

        console.log('[VeriFayda] Creating new user with verified FIN:', fin);

        // Create new user with verified data
        const newUser = new User({
            fin,
            firstName,
            fatherName,
            grandfatherName,
            phone,
            email: email || undefined,
            profilePicture: profilePicture || undefined,
            password, // Will be hashed by User model pre-save hook
            role: 'CUSTOMER'
        });

        await newUser.save();

        // Generate JWT token for auto-login
        const token = jwt.sign(
            { id: newUser._id, role: newUser.role },
            JWT_SECRET,
            { expiresIn: '7d' }
        );

        // Log audit event
        await logAudit({
            userId: newUser._id,
            action: 'FIN_REGISTRATION_COMPLETED',
            details: {
                fin: newUser.fin,
                method: 'VERIFAYDA_OIDC'
            },
            ip: getClientIp(req),
            userAgent: req.get('user-agent')
        });

        console.log('[VeriFayda] Registration completed for FIN:', fin);

        res.status(201).json({
            token,
            user: {
                id: newUser._id,
                fin: newUser.fin,
                firstName: newUser.firstName,
                fatherName: newUser.fatherName,
                grandfatherName: newUser.grandfatherName,
                email: newUser.email,
                phone: newUser.phone,
                profilePicture: newUser.profilePicture,
                role: newUser.role
            },
            message: 'Registration successful'
        });
    } catch (error: any) {
        console.error('[VeriFayda] Registration completion error:', error.message);
        res.status(500).json({ message: 'Registration failed', error: error.message });
    }
};

/**
 * Link FIN to existing account (for users who registered without FIN)
 */
export const linkFINToAccount = async (req: AuthRequest, res: Response) => {
    try {
        const { code, code_verifier } = req.body;

        if (!code || !code_verifier) {
            return res.status(400).json({ message: 'Missing required parameters' });
        }

        const user = await User.findById(req.user.id);
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        // Check if user already has FIN
        if (user.fin) {
            return res.status(400).json({ message: 'Account already has FIN linked' });
        }

        // Exchange code for user info
        const tokenResponse = await exchangeCodeForToken(code, code_verifier);
        const userInfo = await fetchUserInfo(tokenResponse.access_token);

        // Check if FIN is already used by another user
        const existingUser = await User.findOne({ fin: userInfo.sub });
        if (existingUser) {
            return res.status(409).json({ message: 'This FIN is already linked to another account' });
        }

        // Update user with FIN and verified data
        user.fin = userInfo.sub;
        if (userInfo.picture && !user.profilePicture) {
            user.profilePicture = userInfo.picture;
        }
        await user.save();

        // Log audit event
        await logAudit({
            userId: user._id,
            action: 'FIN_LINKED',
            details: {
                fin: userInfo.sub,
                method: 'VERIFAYDA_OIDC'
            },
            ip: getClientIp(req),
            userAgent: req.get('user-agent')
        });

        res.json({
            success: true,
            user: {
                id: user._id,
                fin: user.fin,
                profilePicture: user.profilePicture
            },
            message: 'FIN linked successfully'
        });
    } catch (error: any) {
        console.error('[VeriFayda] FIN linking error:', error.message);
        res.status(500).json({ message: 'Failed to link FIN', error: error.message });
    }
};

/**
 * Get user's FIN verification status
 */
export const getVerificationStatus = async (req: AuthRequest, res: Response) => {
    try {
        const user = await User.findById(req.user.id).select('fin firstName fatherName grandfatherName profilePicture');

        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        res.json({
            verified: Boolean(user.fin),
            fin: user.fin,
            profileComplete: Boolean(user.firstName && user.fatherName && user.grandfatherName)
        });
    } catch (error: any) {
        console.error('[VeriFayda] Status check error:', error.message);
        res.status(500).json({ message: 'Failed to check verification status' });
    }
};

export default {
    handleFINAuth,
    completeRegistration,
    linkFINToAccount,
    getVerificationStatus
};