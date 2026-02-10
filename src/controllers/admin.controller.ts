import { Request, Response } from 'express';
import { triggerAppointmentTimeoutCheck } from '../jobs/appointmentTimeoutJob.js';
import Appointment from '../models/Appointment.js';
import User from '../models/User.js';
import WalletTransaction from '../models/WalletTransaction.js';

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
            { new: true }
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