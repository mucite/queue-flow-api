import { Request, Response } from 'express';
import { triggerAppointmentTimeoutCheck } from '../jobs/appointmentTimeoutJob.js';
import User from '../models/User.js';
import Service from '../models/Service.js';
import Subscription from '../models/Subscription.js';
import SecurityEvent from '../models/SecurityEvent.js';
import OTP from '../models/OTP.js';
import { normalizeEthiopianPhone } from '../utils/phoneUtils.js';
import { logAudit, getClientIp } from '../utils/audit.js';

interface AuthRequest extends Request {
    user?: any;
}

export const triggerTimeoutCheck = async (req: AuthRequest, res: Response) => {
    try {
        const stats = await triggerAppointmentTimeoutCheck();
        res.json({
            success: true,
            message: 'Timeout check completed',
            stats
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const getAllProviders = async (_req: AuthRequest, res: Response) => {
    try {
        const providers = await User.find({ role: 'PROVIDER', deletedAt: null })
            .select('_id firstName fatherName businessName phone isActive isFrozen')
            .sort({ createdAt: -1 });

        res.json(providers);
    } catch (error: any) {
        console.error('Get all providers error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Retrieve OTP code for a user when SMS delivery fails
 * Admin/Staff can use this to manually provide the code to users
 */
export const retrieveOTP = async (req: AuthRequest, res: Response) => {
    try {
        const { phone } = req.body;

        if (!phone || typeof phone !== 'string') {
            return res.status(400).json({ message: 'Phone number is required' });
        }

        const normalizedPhone = normalizeEthiopianPhone(phone);

        const otpRecord = await OTP.findOne({
            phone: normalizedPhone,
            verified: false,
            expiresAt: { $gt: new Date() }
        })
            .sort({ createdAt: -1 })
            .select('otp phone purpose expiresAt smsSent smsFailureReason attempts createdAt');

        if (!otpRecord) {
            return res.status(404).json({
                message: 'No active verification code found for this phone number.',
                hint: 'The code may have expired or already been verified.'
            });
        }

        const user = await User.findOne({ phone: normalizedPhone })
            .select('firstName fatherName phone role')
            .lean();

        const timeRemaining = Math.max(0, Math.floor((otpRecord.expiresAt.getTime() - Date.now()) / 1000));
        const minutesRemaining = Math.ceil(timeRemaining / 60);

        await logAudit({
            userId: req.user.id,
            userRole: req.user.role,
            action: 'OTP_RETRIEVED',
            resource: 'OTP',
            resourceId: otpRecord._id,
            details: {
                targetPhone: normalizedPhone,
                targetUser: user ? `${user.firstName} ${user.fatherName}` : 'Unknown',
                purpose: otpRecord.purpose,
                smsSent: otpRecord.smsSent,
                retrievedBy: `${req.user.role} ${req.user.id}`
            },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        console.log(`[ADMIN OTP] ${req.user.role} retrieved OTP for ${normalizedPhone} - SMS sent: ${otpRecord.smsSent}`);

        res.json({
            success: true,
            otp: otpRecord.otp,
            user: user ? {
                name: `${user.firstName} ${user.fatherName}`,
                phone: normalizedPhone,
                role: user.role
            } : {
                phone: normalizedPhone,
                name: 'Unknown (user not registered)'
            },
            purpose: otpRecord.purpose,
            expiresIn: timeRemaining,
            minutesRemaining,
            smsSent: otpRecord.smsSent,
            smsFailureReason: otpRecord.smsFailureReason,
            attempts: otpRecord.attempts,
            maxAttempts: 5,
            warning: otpRecord.smsSent
                ? 'SMS was successfully sent to this number. User should have received it.'
                : 'SMS delivery failed. You can provide this code to the user manually.',
            instructions: 'Read this code to the user over the phone. Do not share via insecure channels.'
        });
    } catch (error: any) {
        console.error('[ADMIN OTP] Error retrieving OTP:', error);
        res.status(500).json({ message: 'Failed to retrieve verification code' });
    }
};

/**
 * Counts for the admin menu badges and bell: things waiting on an admin.
 *
 * Pending approvals use the same filter as the approval list, so the badge and
 * the list always agree. Security events have no "seen" flag, so the client
 * sends when it last opened the Security page and gets only newer ones
 * (capped at 7 days back, so a first visit is not a wall of history).
 */
export const getAttentionCounts = async (req: Request, res: Response) => {
    try {
        const now = Date.now();
        const weekAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);
        const sinceParam = typeof req.query.securitySince === 'string' ? new Date(req.query.securitySince) : null;
        const securitySince = sinceParam && !isNaN(sinceParam.getTime()) && sinceParam > weekAgo ? sinceParam : weekAgo;

        const [pendingApprovals, endingSoon, securityEvents] = await Promise.all([
            Service.countDocuments({ status: 'PENDING', deletedAt: null }),
            Subscription.countDocuments({
                status: 'ACTIVE',
                currentPeriodEnd: { $gt: new Date(now), $lte: new Date(now + 7 * 24 * 60 * 60 * 1000) },
                nextTier: { $exists: false },
            }),
            SecurityEvent.countDocuments({ createdAt: { $gt: securitySince } }),
        ]);

        res.json({ pendingApprovals, endingSoon, securityEvents });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};
