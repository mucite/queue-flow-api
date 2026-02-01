import { Request, Response } from 'express';
import User from '../models/User.js';
import WalletTransaction from '../models/WalletTransaction.js';
import Appointment from '../models/Appointment.js';
import ProviderPayout from '../models/ProviderPayout.js';
import PlatformWithdrawal from '../models/PlatformWithdrawal.js';
import { cacheService } from '../services/cache.service.js';

interface AuthRequest extends Request {
    user?: any;
}

/**
 * Get comprehensive money overview for admin monitoring
 * Shows total money in system, wallet balances, holds, and transaction stats
 */
export const getMoneyOverview = async (req: AuthRequest, res: Response) => {
    try {
        const { days = 30 } = req.query;

        // Try cache first (5-minute TTL for dashboard stats)
        const cacheKey = `admin:money:overview:${days}`;
        const cached = await cacheService.get(cacheKey);
        if (cached) {
            return res.json(cached);
        }

        const daysAgo = new Date();
        daysAgo.setDate(daysAgo.getDate() - Number(days));

        // Parallelize ALL independent aggregations for maximum performance
        const [
            walletStats,
            transactionStats,
            bookingFeeStats,
            [pendingPayouts, paidPayouts],
            [pendingPlatformShare, withdrawnPlatformShare],
            refundStats,
            recentHighValueTxns
        ] = await Promise.all([
            // 1. Total wallet debt across all users
            User.aggregate([
                { $match: { deletedAt: null } },
                {
                    $group: {
                        _id: null,
                        totalWalletDebt: { $sum: '$walletDebt' },
                        totalCustomers: { $sum: { $cond: [{ $eq: ['$role', 'CUSTOMER'] }, 1, 0] } },
                        totalProviders: { $sum: { $cond: [{ $eq: ['$role', 'PROVIDER'] }, 1, 0] } }
                    }
                }
            ]),

            // 2. Transaction statistics by type
            WalletTransaction.aggregate([
                { $match: { createdAt: { $gte: daysAgo } } },
                {
                    $group: {
                        _id: '$type',
                        count: { $sum: 1 },
                        totalAmount: { $sum: '$amount' }
                    }
                }
            ]),

            // 3. Booking fee statistics
            Appointment.aggregate([
                { $match: { createdAt: { $gte: daysAgo }, bookingFeeStatus: 'PAID' } },
                {
                    $group: {
                        _id: null,
                        totalBookingFees: { $sum: '$bookingFee' },
                        count: { $sum: 1 }
                    }
                }
            ]),

            // 4. Provider payouts (pending and paid) - nested Promise.all
            Promise.all([
                Appointment.aggregate([
                    { $match: { status: 'COMPLETED', payoutStatus: 'PENDING' } },
                    {
                        $group: {
                            _id: null,
                            totalPending: { $sum: '$providerShare' },
                            count: { $sum: 1 }
                        }
                    }
                ]),
                ProviderPayout.aggregate([
                    { $match: { paidAt: { $gte: daysAgo } } },
                    {
                        $group: {
                            _id: null,
                            totalPaid: { $sum: '$amount' },
                            count: { $sum: 1 }
                        }
                    }
                ])
            ]),

            // 5. Platform share (pending and withdrawn) - nested Promise.all
            Promise.all([
                Appointment.aggregate([
                    { $match: { status: 'COMPLETED', platformWithdrawalStatus: 'PENDING' } },
                    {
                        $group: {
                            _id: null,
                            totalPending: { $sum: '$platformShare' },
                            count: { $sum: 1 }
                        }
                    }
                ]),
                PlatformWithdrawal.aggregate([
                    { $match: { paidAt: { $gte: daysAgo } } },
                    {
                        $group: {
                            _id: null,
                            totalWithdrawn: { $sum: '$amount' },
                            count: { $sum: 1 }
                        }
                    }
                ])
            ]),

            // 6. Refund statistics
            WalletTransaction.aggregate([
                { $match: { createdAt: { $gte: daysAgo }, type: 'REFUND' } },
                {
                    $group: {
                        _id: '$reason',
                        count: { $sum: 1 },
                        totalAmount: { $sum: '$amount' }
                    }
                }
            ]),

            // 7. Recent high-value transactions
            WalletTransaction.find({
                createdAt: { $gte: daysAgo },
                $or: [
                    { type: 'PAYMENT', amount: { $gte: 500 } },
                    { type: 'DEBT', amount: { $gte: 100 } },
                    { type: 'DEBT_PAYMENT', amount: { $gte: 500 } },
                    { type: 'REFUND', amount: { $gte: 100 } }
                ]
            })
                .populate('userId', 'firstName fatherName phone role')
                .sort({ amount: -1 })
                .limit(10)
                .lean()
        ]);

        const walletData = walletStats[0] || {
            totalWalletDebt: 0,
            totalCustomers: 0,
            totalProviders: 0
        };

        // Format transaction stats for easier consumption
        const txnBreakdown: any = {};
        transactionStats.forEach((stat: any) => {
            txnBreakdown[stat._id] = {
                count: stat.count,
                totalAmount: stat.totalAmount
            };
        });

        const result = {
            period: `Last ${days} days`,
            timestamp: new Date().toISOString(),

            // Total money in system (debt-based system)
            walletTotals: {
                totalDebt: walletData.totalWalletDebt,
                customerCount: walletData.totalCustomers,
                providerCount: walletData.totalProviders
            },

            // Transaction breakdown (new debt-based system)
            transactions: {
                payments: txnBreakdown.PAYMENT || { count: 0, totalAmount: 0 },
                debt: txnBreakdown.DEBT || { count: 0, totalAmount: 0 },
                debtPayments: txnBreakdown.DEBT_PAYMENT || { count: 0, totalAmount: 0 },
                debtForgiveness: txnBreakdown.DEBT_FORGIVENESS || { count: 0, totalAmount: 0 },
                refunds: txnBreakdown.REFUND || { count: 0, totalAmount: 0 }
            },

            // Revenue statistics
            revenue: {
                bookingFees: {
                    total: bookingFeeStats[0]?.totalBookingFees || 0,
                    count: bookingFeeStats[0]?.count || 0
                },
                platformShare: {
                    pending: pendingPlatformShare[0]?.totalPending || 0,
                    pendingCount: pendingPlatformShare[0]?.count || 0,
                    withdrawn: withdrawnPlatformShare[0]?.totalWithdrawn || 0,
                    withdrawnCount: withdrawnPlatformShare[0]?.count || 0,
                    total: (pendingPlatformShare[0]?.totalPending || 0) +
                           (withdrawnPlatformShare[0]?.totalWithdrawn || 0)
                }
            },

            // Provider payout statistics
            providerPayouts: {
                pending: pendingPayouts[0]?.totalPending || 0,
                pendingCount: pendingPayouts[0]?.count || 0,
                paid: paidPayouts[0]?.totalPaid || 0,
                paidCount: paidPayouts[0]?.count || 0
            },

            // Refund breakdown
            refunds: refundStats.map((stat: any) => ({
                reason: stat._id || 'Unknown',
                count: stat.count,
                totalAmount: stat.totalAmount
            })),

            // Recent high-value transactions
            recentHighValueTransactions: recentHighValueTxns.map((txn: any) => ({
                _id: txn._id,
                user: txn.userId ? `${txn.userId.firstName} ${txn.userId.fatherName}` : 'Unknown',
                phone: txn.userId?.phone,
                role: txn.userId?.role,
                type: txn.type,
                amount: txn.amount,
                reason: txn.reason,
                createdAt: txn.createdAt
            }))
        };

        // Cache the result for 5 minutes
        await cacheService.set(cacheKey, result, 300);

        res.json(result);
    } catch (error: any) {
        console.error('Error fetching money overview:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get detailed transaction history with filtering
 * Allows admins to drill down into specific transaction types
 */
export const getTransactionHistory = async (req: AuthRequest, res: Response) => {
    try {
        const {
            type,
            reason,
            userId,
            minAmount,
            maxAmount,
            startDate,
            endDate,
            page = 1,
            limit = 50
        } = req.query;

        const query: any = {};

        if (type) query.type = type;
        if (reason) query.reason = reason;
        if (userId) query.userId = userId;
        if (minAmount || maxAmount) {
            query.amount = {};
            if (minAmount) query.amount.$gte = Number(minAmount);
            if (maxAmount) query.amount.$lte = Number(maxAmount);
        }
        if (startDate || endDate) {
            query.createdAt = {};
            if (startDate) query.createdAt.$gte = new Date(startDate as string);
            if (endDate) query.createdAt.$lte = new Date(endDate as string);
        }

        const skip = (Number(page) - 1) * Number(limit);

        const [transactions, total] = await Promise.all([
            WalletTransaction.find(query)
                .populate('userId', 'firstName fatherName phone role walletDebt')
                .populate('appointmentId', 'queueNumber appointmentDate')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(Number(limit))
                .lean(),
            WalletTransaction.countDocuments(query)
        ]);

        res.json({
            items: transactions.map((txn: any) => ({
                _id: txn._id,
                user: txn.userId ? {
                    id: txn.userId._id,
                    name: `${txn.userId.firstName} ${txn.userId.fatherName}`,
                    phone: txn.userId.phone,
                    role: txn.userId.role,
                    currentDebt: txn.userId.walletDebt || 0
                } : null,
                appointment: txn.appointmentId ? {
                    id: txn.appointmentId._id,
                    queueNumber: txn.appointmentId.queueNumber,
                    date: txn.appointmentId.appointmentDate
                } : null,
                type: txn.type,
                reason: txn.reason,
                amount: txn.amount,
                createdAt: txn.createdAt
            })),
            total,
            page: Number(page),
            limit: Number(limit),
            totalPages: Math.ceil(total / Number(limit))
        });
    } catch (error: any) {
        console.error('Error fetching transaction history:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get daily money flow statistics
 * Shows money in vs money out over time
 */
export const getDailyMoneyFlow = async (req: AuthRequest, res: Response) => {
    try {
        const { days = 30 } = req.query;
        const daysAgo = new Date();
        daysAgo.setDate(daysAgo.getDate() - Number(days));

        const dailyFlow = await WalletTransaction.aggregate([
            {
                $match: { createdAt: { $gte: daysAgo } }
            },
            {
                $project: {
                    date: {
                        $dateToString: { format: '%Y-%m-%d', date: '$createdAt' }
                    },
                    type: 1,
                    amount: 1
                }
            },
            {
                $group: {
                    _id: {
                        date: '$date',
                        type: '$type'
                    },
                    totalAmount: { $sum: '$amount' },
                    count: { $sum: 1 }
                }
            },
            {
                $sort: { '_id.date': 1 }
            }
        ]);

        // Organize by date
        const flowByDate: any = {};
        dailyFlow.forEach((item: any) => {
            const date = item._id.date;
            if (!flowByDate[date]) {
                flowByDate[date] = {
                    date,
                    topUps: 0,
                    charges: 0,
                    refunds: 0,
                    bookingFees: 0,
                    netFlow: 0
                };
            }

            const amount = item.totalAmount;
            if (item._id.type === 'TOP_UP') {
                flowByDate[date].topUps += amount;
                flowByDate[date].netFlow += amount;
            } else if (item._id.type === 'CHARGE') {
                flowByDate[date].charges += Math.abs(amount);
                flowByDate[date].netFlow -= Math.abs(amount);
            } else if (item._id.type === 'REFUND') {
                flowByDate[date].refunds += amount;
                flowByDate[date].netFlow += amount;
            } else if (item._id.type === 'BOOKING_FEE') {
                flowByDate[date].bookingFees += Math.abs(amount);
                flowByDate[date].netFlow -= Math.abs(amount);
            }
        });

        const dailyData = Object.values(flowByDate);

        res.json({
            period: `Last ${days} days`,
            dailyFlow: dailyData
        });
    } catch (error: any) {
        console.error('Error fetching daily money flow:', error);
        res.status(500).json({ message: error.message });
    }
};
