import { Request, Response } from 'express';
import Dispute from '../models/Dispute.js';
import Appointment from '../models/Appointment.js';
import Payment from '../models/Payment.js';
import User from '../models/User.js';
import WalletTransaction from '../models/WalletTransaction.js';
import { refundPayment, verifyPayment } from '../services/chapa.service.js';
import { sendToUser } from '../utils/eventBus.js';
import { logAudit, getClientIp } from '../utils/audit.js';

interface AuthRequest extends Request {
    user?: any;
}

/**
 * Customer creates a dispute for appointment that was missed/not served
 */
export const createDispute = async (req: AuthRequest, res: Response) => {
    try {
        const { appointmentId, type, reason } = req.body;

        if (!appointmentId || !type || !reason) {
            return res.status(400).json({ message: 'appointmentId, type, and reason are required' });
        }

        // Verify appointment exists and belongs to user
        const appointment = await Appointment.findById(appointmentId);
        if (!appointment) {
            return res.status(404).json({ message: 'Appointment not found' });
        }

        if (String(appointment.userId) !== String(req.user.id)) {
            return res.status(403).json({ message: 'Not your appointment' });
        }

        // Only allow disputes for MISSED or CANCELLED appointments
        if (!['MISSED', 'CANCELLED', 'MISSED_TIMEOUT', 'MISSED_EXPIRED'].includes(appointment.status)) {
            return res.status(400).json({ message: 'Can only dispute missed or cancelled appointments' });
        }

        // Check if dispute already exists
        const existing = await Dispute.findOne({ appointmentId, status: { $ne: 'REJECTED' } });
        if (existing) {
            return res.status(400).json({ message: 'Dispute already submitted for this appointment' });
        }

        // Create dispute
        const dispute = await Dispute.create({
            appointmentId,
            userId: req.user.id,
            type,
            reason
        });

        // Update appointment with dispute status
        await Appointment.findByIdAndUpdate(appointmentId, {
            disputeStatus: 'PENDING'
        });

        await logAudit({
            userId: req.user.id,
            userRole: 'CUSTOMER',
            action: 'DISPUTE_CREATE',
            resource: 'Dispute',
            resourceId: dispute._id,
            details: { appointmentId, type, reason },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        res.status(201).json(dispute);
    } catch (error: any) {
        console.error('Create dispute error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get disputes for current user
 */
export const getMyDisputes = async (req: AuthRequest, res: Response) => {
    try {
        const disputes = await Dispute.find({ userId: req.user.id })
            .populate('appointmentId')
            .sort({ createdAt: -1 });

        res.json(disputes);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

/**
 * Admin: List all disputes
 */
export const listDisputes = async (req: AuthRequest, res: Response) => {
    try {
        const { status, page, limit } = req.query;
        const query: any = {};
        if (status) query.status = status;

        const normalizedPage = Math.max(1, Number(page) || 1);
        const normalizedLimit = Math.min(100, Math.max(1, Number(limit) || 50));
        const skip = (normalizedPage - 1) * normalizedLimit;

        const [disputes, total] = await Promise.all([
            Dispute.find(query)
                .populate('userId', 'firstName fatherName grandfatherName phone email')
                .populate({
                    path: 'appointmentId',
                    populate: {
                        path: 'serviceId',
                        select: 'name providerName subCity woreda'
                    }
                })
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(normalizedLimit)
                .lean(),
            Dispute.countDocuments(query)
        ]);

        res.json({
            items: disputes,
            total,
            page: normalizedPage,
            limit: normalizedLimit
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

/**
 * Admin: Resolve dispute with refund
 */
export const resolveDisputeWithRefund = async (req: AuthRequest, res: Response) => {
    try {
        const { resolution } = req.body;
        const disputeId = req.params.id || req.body.disputeId;

        if (!disputeId) {
            return res.status(400).json({ message: 'disputeId is required' });
        }

        const dispute = await Dispute.findById(disputeId).populate('appointmentId');
        if (!dispute) {
            return res.status(404).json({ message: 'Dispute not found' });
        }

        if (dispute.status !== 'PENDING') {
            return res.status(400).json({ message: 'Dispute already resolved' });
        }

        const appointment: any = dispute.appointmentId;
        if (!appointment) {
            return res.status(404).json({ message: 'Appointment not found' });
        }

        // Update appointment status to reflect refund
        appointment.status = 'CANCELLED';
        appointment.cancellationReason = 'Dispute approved - refunded';
        appointment.cancelledByRole = 'ADMIN';
        appointment.cancelledAt = new Date();
        appointment.disputeStatus = 'APPROVED_REFUND';
        await appointment.save();

        // Find original payment
        const payment = await Payment.findOne({
            appointmentId: appointment._id,
            status: 'COMPLETED'
        });

        if (!payment) {
            return res.status(404).json({ message: 'Payment not found for refund' });
        }

        if (!payment.chapaReference) {
            return res.status(400).json({ message: 'Payment missing Chapa reference - cannot process refund' });
        }

        // If the reference looks like our tx_ref (tx_*), try to get Chapa's actual reference first
        let chapaRef = payment.chapaReference;
        if (chapaRef.startsWith('tx_')) {
            try {
                const verification = await verifyPayment(chapaRef);
                if (verification.data.status === 'success' && verification.data.reference) {
                    chapaRef = verification.data.reference;
                    // Update payment for future use
                    payment.chapaReference = chapaRef;
                    await payment.save();
                }
            } catch (verifyError: any) {
                console.warn('[Dispute] Could not verify old payment reference:', verifyError.message);
            }
        }

        // Process Chapa refund
        try {
            const refundResponse = await refundPayment(
                chapaRef,
                payment.bookingFee,
                `Dispute resolved - ${resolution || 'Service not provided'}`
            );

            // Update payment status
            payment.status = 'REFUNDED';
            payment.refundedAt = new Date();
            payment.refundReference = refundResponse.data.refund_id;
            await payment.save();

            // Create refund transaction
            await WalletTransaction.create({
                userId: dispute.userId,
                appointmentId: appointment._id,
                type: 'REFUND',
                reason: 'DISPUTE_REFUND',
                reasonFormatted: 'Dispute Approved - Refund',
                amount: payment.bookingFee
            });

        } catch (chapaError: any) {
            console.error('[Dispute] Chapa refund failed:', chapaError.message);
            return res.status(500).json({
                message: 'Refund processing failed: ' + (chapaError.message || 'Unknown error')
            });
        }

        // Clear any debt from missed appointment
        const user = await User.findById(dispute.userId);
        if (user && user.walletDebt > 0) {
            const debtCleared = Math.min(user.walletDebt, 25); // NO_SHOW_FEE
            await User.findByIdAndUpdate(dispute.userId, {
                $inc: { walletDebt: -debtCleared }
            });

            await WalletTransaction.create({
                userId: dispute.userId,
                type: 'DEBT_FORGIVENESS',
                reason: 'DISPUTE_RESOLVED',
                // @ts-ignore - reasonFormatted exists in model, IDE cache issue
                reasonFormatted: 'Dispute Approved - Debt Forgiven',
                amount: debtCleared,
                debtAmount: -debtCleared
            });
        }

        // Update dispute
        dispute.status = 'APPROVED_REFUND';
        dispute.resolution = resolution || 'Full refund processed';
        dispute.resolvedBy = req.user.id;
        dispute.resolvedAt = new Date();
        await dispute.save();

        // Notify user
        sendToUser(String(dispute.userId), 'dispute-resolved', {
            disputeId: dispute._id,
            resolution: 'REFUND',
            refundAmount: payment.bookingFee
        });

        await logAudit({
            userId: req.user.id,
            userRole: 'ADMIN',
            action: 'DISPUTE_RESOLVE_REFUND',
            resource: 'Dispute',
            resourceId: dispute._id,
            details: { refundAmount: payment.bookingFee },
            status: 'SUCCESS'
        });

        res.json({ dispute, refundAmount: payment.bookingFee });
    } catch (error: any) {
        console.error('[Dispute] Refund processing error:', error.message);
        res.status(500).json({
            message: error.message || 'Failed to process refund'
        });
    }
};

/**
 * Admin: Reject dispute
 */
export const rejectDispute = async (req: AuthRequest, res: Response) => {
    try {
        const { resolution } = req.body;
        const disputeId = req.params.id || req.body.disputeId;

        if (!disputeId || !resolution) {
            return res.status(400).json({ message: 'disputeId and resolution are required' });
        }

        const dispute = await Dispute.findById(disputeId);
        if (!dispute) {
            return res.status(404).json({ message: 'Dispute not found' });
        }

        if (dispute.status !== 'PENDING') {
            return res.status(400).json({ message: 'Dispute already resolved' });
        }

        dispute.status = 'REJECTED';
        dispute.resolution = resolution;
        dispute.resolvedBy = req.user.id;
        dispute.resolvedAt = new Date();
        await dispute.save();

        // Update appointment with rejected dispute status
        await Appointment.findByIdAndUpdate(dispute.appointmentId, {
            disputeStatus: 'REJECTED'
        });

        // Notify user
        sendToUser(String(dispute.userId), 'dispute-resolved', {
            disputeId: dispute._id,
            resolution: 'REJECTED',
            reason: resolution
        });

        await logAudit({
            userId: req.user.id,
            userRole: 'ADMIN',
            action: 'DISPUTE_REJECT',
            resource: 'Dispute',
            resourceId: dispute._id,
            details: { resolution },
            status: 'SUCCESS'
        });

        res.json(dispute);
    } catch (error: any) {
        console.error('Reject dispute error:', error);
        res.status(500).json({ message: error.message });
    }
};

export default {
    createDispute,
    getMyDisputes,
    listDisputes,
    resolveDisputeWithRefund,
    rejectDispute
};