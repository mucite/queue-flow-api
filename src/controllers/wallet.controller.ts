import { Request, Response } from 'express';
import User from '../models/User';
import WalletTransaction from '../models/WalletTransaction';
import TopUpRequest from '../models/TopUpRequest';
import BookingFeeRequest from '../models/BookingFeeRequest';
import Appointment from '../models/Appointment';
import PenaltyRequest from '../models/PenaltyRequest';
import { sendToRole, sendToUser } from '../utils/eventBus';

interface AuthRequest extends Request {
    user?: any;
}

const MIN_TOP_UP = 50;

export const getWallet = async (req: AuthRequest, res: Response) => {
    try {
        const user = await User.findById(req.user.id).select('walletBalance walletHold');
        if (!user) return res.status(404).json({ message: 'User not found' });
        res.json({ walletBalance: user.walletBalance, walletHold: user.walletHold });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const topUpWallet = async (req: AuthRequest, res: Response) => {
    try {
        const { amount } = req.body;
        const normalizedAmount = Number(amount);
        if (!Number.isFinite(normalizedAmount) || normalizedAmount < MIN_TOP_UP) {
            return res.status(400).json({ message: `Minimum top-up is ${MIN_TOP_UP}` });
        }

        const user = await User.findByIdAndUpdate(
            req.user.id,
            { $inc: { walletBalance: normalizedAmount } },
            { new: true }
        ).select('walletBalance walletHold');

        if (!user) return res.status(404).json({ message: 'User not found' });

        await WalletTransaction.create({
            userId: req.user.id,
            type: 'TOP_UP',
            amount: normalizedAmount
        });

        res.json({ walletBalance: user.walletBalance, walletHold: user.walletHold });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const createTopUpRequest = async (req: AuthRequest, res: Response) => {
    try {
        const { amount, txId } = req.body;
        const normalizedAmount = Number(amount);
        if (!Number.isFinite(normalizedAmount) || normalizedAmount < MIN_TOP_UP) {
            return res.status(400).json({ message: `Minimum top-up is ${MIN_TOP_UP}` });
        }
        if (!txId || typeof txId !== 'string') {
            return res.status(400).json({ message: 'Transaction ID is required' });
        }

        const pendingExists = await TopUpRequest.findOne({ userId: req.user.id, status: 'PENDING' });
        if (pendingExists) {
            return res.status(400).json({ message: 'You already have a pending top-up request' });
        }

        const request = await TopUpRequest.create({
            userId: req.user.id,
            amount: normalizedAmount,
            txId: txId.trim(),
            status: 'PENDING'
        });

        sendToRole('ADMIN', 'topup-request-created', {
            id: request._id,
            userId: request.userId,
            amount: request.amount,
            txId: request.txId
        });

        res.status(201).json(request);
    } catch (error: any) {
        if (error?.code === 11000) {
            return res.status(400).json({ message: 'Transaction ID already used' });
        }
        res.status(500).json({ message: error.message });
    }
};

export const listTopUpRequests = async (req: AuthRequest, res: Response) => {
    try {
        const { status } = req.query;
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const skip = (page - 1) * limit;

        const query: any = {};
        if (status) query.status = status;
        if (req.user.role === 'CUSTOMER') {
            query.userId = req.user.id;
        }

        const [list, total] = await Promise.all([
            TopUpRequest.find(query)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .populate('userId', 'firstName fatherName phone')
                .lean(),
            TopUpRequest.countDocuments(query)
        ]);

        res.json({ items: list, total, page, limit });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const listWalletTransactions = async (req: AuthRequest, res: Response) => {
    try {
        const limit = Math.max(1, Math.min(Number(req.query.limit) || 5, 200));
        const page = Math.max(1, Number(req.query.page) || 1);
        const skip = (page - 1) * limit;
        const query = { userId: req.user.id };
        const [items, total] = await Promise.all([
            WalletTransaction.find(query)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .populate({
                    path: 'appointmentId',
                    select: 'appointmentDate serviceId status',
                    populate: { path: 'serviceId', select: 'name providerName subCity subcity woreda' }
                })
                .lean(),
            WalletTransaction.countDocuments(query)
        ]);
        res.json({
            items,
            total,
            page,
            limit
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const approveTopUpRequest = async (req: AuthRequest, res: Response) => {
    try {
        const request = await TopUpRequest.findById(req.params.id);
        if (!request) return res.status(404).json({ message: 'Top-up request not found' });
        if (request.status !== 'PENDING') {
            return res.status(400).json({ message: 'Top-up request already processed' });
        }

        const user = await User.findByIdAndUpdate(
            request.userId,
            { $inc: { walletBalance: request.amount } },
            { new: true }
        );
        if (!user) return res.status(404).json({ message: 'User not found' });

        await WalletTransaction.create({
            userId: request.userId,
            type: 'TOP_UP',
            reason: 'TOP_UP',
            amount: request.amount
        });

        request.status = 'APPROVED';
        request.reviewedBy = req.user.id;
        request.reviewedAt = new Date();
        await request.save();

        sendToRole('ADMIN', 'topup-request-updated', { id: request._id, status: 'APPROVED' });
        sendToUser(String(request.userId), 'wallet-updated', { reason: 'topup-approved' });
        sendToUser(String(request.userId), 'topup-request-updated', { id: request._id, status: 'APPROVED' });

        res.json(request);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const declineTopUpRequest = async (req: AuthRequest, res: Response) => {
    try {
        const request = await TopUpRequest.findById(req.params.id);
        if (!request) return res.status(404).json({ message: 'Top-up request not found' });
        if (request.status !== 'PENDING') {
            return res.status(400).json({ message: 'Top-up request already processed' });
        }

        request.status = 'DECLINED';
        request.declineReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : 'Transaction not received';
        request.reviewedBy = req.user.id;
        request.reviewedAt = new Date();
        await request.save();

        sendToRole('ADMIN', 'topup-request-updated', { id: request._id, status: 'DECLINED', reason: request.declineReason });
        sendToUser(String(request.userId), 'topup-request-updated', { id: request._id, status: 'DECLINED', reason: request.declineReason });

        res.json(request);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const listBookingFeeRequests = async (req: AuthRequest, res: Response) => {
    try {
        const { status } = req.query;
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const skip = (page - 1) * limit;

        const query: any = {};
        if (status) query.status = status;

        const [list, total] = await Promise.all([
            BookingFeeRequest.find(query)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .populate('userId', 'firstName fatherName phone')
                .populate({
                    path: 'appointmentId',
                    select: 'appointmentDate bookingFee bookingFeeStatus serviceId status',
                    populate: {
                        path: 'serviceId',
                        select: 'name providerName subCity subcity woreda'
                    }
                })
                .lean(),
            BookingFeeRequest.countDocuments(query)
        ]);

        res.json({ items: list, total, page, limit });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const listPenaltyRequests = async (req: AuthRequest, res: Response) => {
    try {
        const { status } = req.query;
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const skip = (page - 1) * limit;

        const query: any = {};
        if (status) query.status = status;

        const [list, total] = await Promise.all([
            PenaltyRequest.find(query)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .populate('userId', 'firstName fatherName phone')
                .populate({
                    path: 'appointmentId',
                    select: 'appointmentDate serviceId status',
                    populate: {
                        path: 'serviceId',
                        select: 'name providerName subCity subcity woreda'
                    }
                })
                .lean(),
            PenaltyRequest.countDocuments(query)
        ]);

        res.json({ items: list, total, page, limit });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const approvePenaltyRequest = async (req: AuthRequest, res: Response) => {
    try {
        const request = await PenaltyRequest.findById(req.params.id);
        if (!request) return res.status(404).json({ message: 'Penalty request not found' });
        if (request.status !== 'PENDING') {
            return res.status(400).json({ message: 'Penalty request already processed' });
        }

        const appointment = await Appointment.findById(request.appointmentId);
        if (!appointment) return res.status(404).json({ message: 'Appointment not found' });

        const user = await User.findOneAndUpdate(
            { _id: request.userId, walletHold: { $gte: request.amount } },
            { $inc: { walletHold: -request.amount } },
            { new: true }
        );
        if (!user) return res.status(400).json({ message: 'Insufficient wallet hold balance' });

        await WalletTransaction.create({
            userId: request.userId,
            appointmentId: request.appointmentId,
            type: 'CHARGE',
            reason: 'PENALTY_CHARGE',
            amount: request.amount
        });

        appointment.platformShare = request.platformShare;
        appointment.providerShare = request.providerShare;
        appointment.payoutStatus = 'PENDING';
        appointment.paymentStatus = 'CHARGED';
        appointment.penaltyType = request.type;
        await appointment.save();

        request.status = 'APPROVED';
        request.reviewedBy = req.user.id;
        request.reviewedAt = new Date();
        await request.save();

        sendToRole('ADMIN', 'penalty-request-updated', { id: request._id, status: 'APPROVED' });
        sendToUser(String(request.userId), 'wallet-updated', { reason: 'penalty-approved' });

        res.json(request);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const declinePenaltyRequest = async (req: AuthRequest, res: Response) => {
    try {
        const request = await PenaltyRequest.findById(req.params.id);
        if (!request) return res.status(404).json({ message: 'Penalty request not found' });
        if (request.status !== 'PENDING') {
            return res.status(400).json({ message: 'Penalty request already processed' });
        }

        const appointment = await Appointment.findById(request.appointmentId);
        if (!appointment) return res.status(404).json({ message: 'Appointment not found' });

        const user = await User.findOneAndUpdate(
            { _id: request.userId, walletHold: { $gte: request.amount } },
            { $inc: { walletBalance: request.amount, walletHold: -request.amount } },
            { new: true }
        );
        if (!user) return res.status(400).json({ message: 'Insufficient wallet hold balance' });

        await WalletTransaction.create({
            userId: request.userId,
            appointmentId: request.appointmentId,
            type: 'RELEASE',
            reason: 'PENALTY_RELEASE',
            amount: request.amount
        });

        appointment.paymentStatus = 'RELEASED';
        appointment.platformShare = 0;
        appointment.providerShare = 0;
        appointment.penaltyType = undefined;
        await appointment.save();

        request.status = 'DECLINED';
        request.reviewedBy = req.user.id;
        request.reviewedAt = new Date();
        await request.save();

        sendToRole('ADMIN', 'penalty-request-updated', { id: request._id, status: 'DECLINED' });
        sendToUser(String(request.userId), 'wallet-updated', { reason: 'penalty-declined' });

        res.json(request);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const approveBookingFeeRequest = async (req: AuthRequest, res: Response) => {
    try {
        const request = await BookingFeeRequest.findById(req.params.id);
        if (!request) return res.status(404).json({ message: 'Booking fee request not found' });
        if (request.status !== 'PENDING') {
            return res.status(400).json({ message: 'Booking fee request already processed' });
        }
        await approveBookingFeeRequestInternal(request, req.user.id);
        res.json(request);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

const approveBookingFeeRequestInternal = async (request: any, reviewerId: string) => {
    const appointment = await Appointment.findById(request.appointmentId);
    if (!appointment) throw new Error('Appointment not found');
    if (appointment.bookingFeeStatus === 'PAID') {
        throw new Error('Booking fee already paid');
    }

    const user = await User.findOneAndUpdate(
        { _id: request.userId, walletHold: { $gte: request.amount } },
        { $inc: { walletHold: -request.amount } },
        { new: true }
    );
    if (!user) throw new Error('Insufficient wallet hold balance');

    await WalletTransaction.create({
        userId: request.userId,
        appointmentId: request.appointmentId,
        type: 'BOOKING_FEE',
        reason: 'BOOKING_FEE_CHARGE',
        amount: request.amount
    });

    appointment.bookingFeeStatus = 'PAID';
    await appointment.save();

    request.status = 'APPROVED';
    request.reviewedBy = reviewerId;
    request.reviewedAt = new Date();
    await request.save();

    sendToRole('ADMIN', 'booking-fee-request-updated', { id: request._id, status: 'APPROVED' });
    sendToUser(String(request.userId), 'wallet-updated', { reason: 'booking-fee-approved' });
};

export const approveBookingFeeMonth = async (req: AuthRequest, res: Response) => {
    try {
        const { month } = req.body;
        if (!month || !/^\d{4}-\d{2}$/.test(String(month))) {
            return res.status(400).json({ message: 'Valid month (YYYY-MM) is required' });
        }
        const [year, monthPart] = String(month).split('-').map(Number);
        const start = new Date(Date.UTC(year, monthPart - 1, 1, 0, 0, 0));
        const end = new Date(Date.UTC(year, monthPart, 1, 0, 0, 0));

        const requests = await BookingFeeRequest.find({
            status: 'PENDING',
            createdAt: { $gte: start, $lt: end }
        });

        let approved = 0;
        const failed: Array<{ id: string; reason: string }> = [];

        for (const request of requests) {
            try {
                await approveBookingFeeRequestInternal(request, req.user.id);
                approved += 1;
            } catch (error: any) {
                failed.push({ id: String(request._id), reason: error.message || 'Failed' });
            }
        }

        res.json({ month, approved, failed });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const declineBookingFeeRequest = async (req: AuthRequest, res: Response) => {
    try {
        const request = await BookingFeeRequest.findById(req.params.id);
        if (!request) return res.status(404).json({ message: 'Booking fee request not found' });
        if (request.status !== 'PENDING') {
            return res.status(400).json({ message: 'Booking fee request already processed' });
        }

        const appointment = await Appointment.findById(request.appointmentId);
        if (!appointment) return res.status(404).json({ message: 'Appointment not found' });

        const user = await User.findOneAndUpdate(
            { _id: request.userId, walletHold: { $gte: request.amount } },
            { $inc: { walletBalance: request.amount, walletHold: -request.amount } },
            { new: true }
        );
        if (!user) return res.status(400).json({ message: 'Insufficient wallet hold balance' });

        await WalletTransaction.create({
            userId: request.userId,
            appointmentId: request.appointmentId,
            type: 'RELEASE',
            reason: 'BOOKING_FEE_RELEASE',
            amount: request.amount
        });

        appointment.bookingFeeStatus = 'DECLINED';
        await appointment.save();

        request.status = 'DECLINED';
        request.reviewedBy = req.user.id;
        request.reviewedAt = new Date();
        await request.save();

        sendToRole('ADMIN', 'booking-fee-request-updated', { id: request._id, status: 'DECLINED' });
        sendToUser(String(request.userId), 'wallet-updated', { reason: 'booking-fee-declined' });

        res.json(request);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};
