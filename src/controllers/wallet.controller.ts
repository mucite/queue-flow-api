import { Request, Response } from 'express';
import User from '../models/User.js';
import WalletTransaction, { formatTransactionReason } from '../models/WalletTransaction.js';
import { sendToUser } from '../utils/eventBus.js';

interface AuthRequest extends Request {
    user?: any;
}

export const getWallet = async (req: AuthRequest, res: Response) => {
    try {
        const user = await User.findById(req.user.id).select('walletDebt');
        if (!user) return res.status(404).json({ message: 'User not found' });
        res.json({
            walletDebt: user.walletDebt
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const getDebt = async (req: AuthRequest, res: Response) => {
    try {
        const user = await User.findById(req.user.id).select('walletDebt');
        if (!user) return res.status(404).json({ message: 'User not found' });

        // Pagination parameters
        const limit = Math.max(1, Math.min(Number(req.query.limit) || 5, 200));
        const page = Math.max(1, Number(req.query.page) || 1);
        const skip = (page - 1) * limit;

        // Date filtering - current Ethiopian month (last 30 days as approximation)
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

        // Build query
        const query: any = {
            userId: req.user.id,
            type: 'DEBT',
            createdAt: { $gte: thirtyDaysAgo }
        };

        // Get debt history with pagination
        const [debtHistory, total] = await Promise.all([
            WalletTransaction.find(query)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .populate('appointmentId', 'appointmentDate serviceId')
                .lean(),
            WalletTransaction.countDocuments(query)
        ]);

        // Format reasons for readability
        const formattedHistory = debtHistory.map(item => ({
            ...item,
            reasonFormatted: formatTransactionReason(item.reason)
        }));

        res.json({
            walletDebt: user.walletDebt,
            debtHistory: formattedHistory,
            total,
            page,
            limit
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const forgiveDebt = async (req: AuthRequest, res: Response) => {
    try {
        const { userId, amount, reason } = req.body;

        if (!userId) {
            return res.status(400).json({ message: 'User ID is required' });
        }

        const user = await User.findById(userId).select('firstName fatherName walletDebt');
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        if (user.walletDebt <= 0) {
            return res.status(400).json({ message: 'User has no debt to forgive' });
        }

        // Calculate forgiveness amount
        let forgivenAmount: number;
        if (amount === 'full') {
            forgivenAmount = user.walletDebt;
        } else {
            forgivenAmount = Math.min(Number(amount), user.walletDebt);
        }

        if (!Number.isFinite(forgivenAmount) || forgivenAmount <= 0) {
            return res.status(400).json({ message: 'Invalid forgiveness amount' });
        }

        const oldDebt = user.walletDebt;
        const newDebt = oldDebt - forgivenAmount;

        // Update user debt
        await User.findByIdAndUpdate(userId, {
            $inc: { walletDebt: -forgivenAmount }
        });

        // Create debt forgiveness transaction
        await WalletTransaction.create({
            userId,
            type: 'DEBT_FORGIVENESS',
            reason: reason || 'ADMIN_FORGIVENESS',
            amount: forgivenAmount,
            debtAmount: -forgivenAmount,
            forgivenBy: req.user.id
        });

        // Notify user
        sendToUser(String(userId), 'debt-forgiven', {
            amount: forgivenAmount,
            oldDebt,
            newDebt,
            forgivenBy: `${req.user.firstName || 'Admin'}`
        });

        res.json({
            success: true,
            oldDebt,
            newDebt,
            forgivenAmount,
            forgivenBy: req.user.firstName || 'Admin',
            userName: `${user.firstName} ${user.fatherName}`
        });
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

        // Format reasons for readability
        const formattedItems = items.map(item => ({
            ...item,
            reasonFormatted: formatTransactionReason(item.reason)
        }));

        res.json({
            items: formattedItems,
            total,
            page,
            limit
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};