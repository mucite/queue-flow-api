import { Request, Response } from 'express';
import { triggerAppointmentTimeoutCheck } from '../jobs/appointmentTimeoutJob.js';
import Appointment from '../models/Appointment.js';
import User from '../models/User.js';
import WalletTransaction from '../models/WalletTransaction.js';
import OTP from '../models/OTP.js';
import { normalizeEthiopianPhone } from '../utils/phoneUtils.js';
import { logAudit, getClientIp } from '../utils/audit.js';

interface AuthRequest extends Request {
    user?: any;
}

/**
 * Manually trigger appointment timeout check
 * For testing or immediate processing
 */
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

/**
 * Get appointment timeout statistics
 * Shows recent timeout refunds and stats
 */
export const getTimeoutStats = async (req: AuthRequest, res: Response) => {
    try {
        const { days = 7 } = req.query;
        const daysAgo = new Date();
        daysAgo.setDate(daysAgo.getDate() - Number(days));

        // Get timeout refunds count and amount
        const [timeoutRefunds, totalRefunded, recentTimeouts] = await Promise.all([
            Appointment.countDocuments({
                status: { $in: ['MISSED_TIMEOUT', 'MISSED_EXPIRED'] },
                cancelledAt: { $gte: daysAgo }
            }),
            WalletTransaction.aggregate([
                {
                    $match: {
                        reason: 'TIMEOUT_REFUND',
                        createdAt: { $gte: daysAgo }
                    }
                },
                {
                    $group: {
                        _id: null,
                        total: { $sum: '$amount' }
                    }
                }
            ]),
            Appointment.find({
                status: { $in: ['MISSED_TIMEOUT', 'MISSED_EXPIRED'] },
                cancelledAt: { $gte: daysAgo }
            })
                .populate('userId', 'firstName fatherName phone')
                .populate('serviceId', 'name providerName')
                .sort({ cancelledAt: -1 })
                .limit(50)
                .lean()
        ]);

        // Get waiting appointments at risk
        const now = new Date();
        const thirtyMinutesAgo = new Date(now.getTime() - 30 * 60 * 1000);
        const threeHoursAgo = new Date(now.getTime() - 3 * 60 * 60 * 1000);

        const [softReminderCount, hardTimeoutRisk] = await Promise.all([
            Appointment.countDocuments({
                status: 'WAITING',
                paymentStatus: 'HELD',
                appointmentDate: { $lt: thirtyMinutesAgo.toISOString(), $gte: threeHoursAgo.toISOString() }
            }),
            Appointment.countDocuments({
                status: 'WAITING',
                paymentStatus: 'HELD',
                appointmentDate: { $lt: threeHoursAgo.toISOString() }
            })
        ]);

        res.json({
            period: `Last ${days} days`,
            timeoutRefunds,
            totalRefundedAmount: totalRefunded[0]?.total || 0,
            currentlyAtRisk: {
                softReminder: softReminderCount,
                hardTimeout: hardTimeoutRisk
            },
            recentTimeouts: recentTimeouts.map((apt: any) => ({
                _id: apt._id,
                customer: apt.userId ? `${apt.userId.firstName} ${apt.userId.fatherName}` : 'Unknown',
                phone: apt.userId?.phone,
                service: apt.serviceId?.name,
                provider: apt.providerName,
                appointmentDate: apt.appointmentDate,
                cancelledAt: apt.cancelledAt,
                refundAmount: apt.heldAmount,
                reason: apt.cancellationReason,
                status: apt.status
            }))
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get override statistics
 * Shows appointments where service was delivered offline after timeout
 */
export const getOverrideStats = async (req: AuthRequest, res: Response) => {
    try {
        const { days = 7 } = req.query;
        const daysAgo = new Date();
        daysAgo.setDate(daysAgo.getDate() - Number(days));

        // Find appointments marked COMPLETED after being MISSED_TIMEOUT
        // These are identified by having OFFLINE_SERVICE_DEBT transaction
        const overrides = await WalletTransaction.find({
            reason: 'OFFLINE_SERVICE_DEBT',
            createdAt: { $gte: daysAgo }
        })
            .populate('userId', 'firstName fatherName phone')
            .populate('appointmentId')
            .sort({ createdAt: -1 })
            .lean();

        const overrideCount = overrides.length;
        const totalDebt = overrides.reduce((sum: number, txn: any) => sum + Math.abs(txn.amount), 0);

        res.json({
            period: `Last ${days} days`,
            overrideCount,
            totalDebtCreated: totalDebt,
            overrides: overrides.map((txn: any) => ({
                _id: txn._id,
                customer: txn.userId ? `${txn.userId.firstName} ${txn.userId.fatherName}` : 'Unknown',
                phone: txn.userId?.phone,
                appointmentId: txn.appointmentId?._id,
                serviceName: txn.appointmentId?.serviceId?.name,
                amount: Math.abs(txn.amount),
                createdAt: txn.createdAt,
                description: txn.description
            }))
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

/**
 * Toggle on-site booking add-on for a provider
 * Admin-only: Controls whether staff can book on-site appointments (+1 ETB fee per booking)
 */
export const toggleProviderOnSiteBooking = async (req: AuthRequest, res: Response) => {
    try {
        const { providerId } = req.params;
        const { enabled } = req.body;

        if (typeof enabled !== 'boolean') {
            return res.status(400).json({ message: 'enabled must be a boolean' });
        }

        const provider = await User.findByIdAndUpdate(
            providerId,
            { onSiteBookingEnabled: enabled },
            { returnDocument: 'after' }
        ).select('businessName onSiteBookingEnabled');

        if (!provider) {
            return res.status(404).json({ message: 'Provider not found' });
        }

        console.log(`[ADMIN] On-site booking ${enabled ? 'ENABLED' : 'DISABLED'} for provider ${provider.businessName} (${providerId})`);

        res.json({
            success: true,
            message: `On-site booking ${enabled ? 'enabled' : 'disabled'} for provider`,
            provider
        });
    } catch (error: any) {
        console.error('Toggle on-site booking error:', error);
        res.status(500).json({ message: error.message });
    }
};
export const getAllProviders = async (req: AuthRequest, res: Response) => {
    try {
        const providers = await User.find({ role: 'PROVIDER' })
            .select('_id firstName fatherName businessName phone onSiteBookingEnabled')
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
 * POST /admin/retrieve-otp
 * Body: { phone: string }
 */
export const retrieveOTP = async (req: AuthRequest, res: Response) => {
    try {
        const { phone } = req.body;

        if (!phone || typeof phone !== 'string') {
            return res.status(400).json({ message: 'Phone number is required' });
        }

        const normalizedPhone = normalizeEthiopianPhone(phone);

        // Find the most recent valid OTP for this phone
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

        // Find user info for context
        const user = await User.findOne({ phone: normalizedPhone })
            .select('firstName fatherName phone role')
            .lean();

        // Calculate time remaining
        const timeRemaining = Math.max(0, Math.floor((otpRecord.expiresAt.getTime() - Date.now()) / 1000));
        const minutesRemaining = Math.ceil(timeRemaining / 60);

        // Log audit trail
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
