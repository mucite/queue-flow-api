import { Request, Response } from 'express';
import Payment from '../models/Payment.js';
import SubscriptionPayment from '../models/SubscriptionPayment.js';

/**
 * Generate Tax Report - Extract all completed transactions for tax purposes
 * GET /api/admin/tax-report?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&format=json|csv
 */
export const generateTaxReport = async (req: Request, res: Response) => {
    try {
        const { startDate, endDate, format = 'json' } = req.query;

        // Build date filter
        const dateFilter: any = { status: 'COMPLETED' };

        if (startDate || endDate) {
            dateFilter.completedAt = {};
            if (startDate) {
                // Start from beginning of the day (00:00:00)
                const startDateObj = new Date(startDate as string);
                startDateObj.setHours(0, 0, 0, 0);
                dateFilter.completedAt.$gte = startDateObj;
            }
            if (endDate) {
                // Include the entire end date (until 23:59:59)
                const endDateObj = new Date(endDate as string);
                endDateObj.setHours(23, 59, 59, 999);
                dateFilter.completedAt.$lte = endDateObj;
            }
        }

        // Fetch all completed payments (appointments/bookings)
        const bookingPayments = await Payment.find(dateFilter)
            .populate('userId', 'firstName fatherName email phone')
            .populate('appointmentData.serviceId', 'name category')
            .sort({ completedAt: -1 })
            .lean();

        // Fetch all completed subscription payments
        const subscriptionPayments = await SubscriptionPayment.find(dateFilter)
            .populate('userId', 'firstName fatherName email phone')
            .populate('subscriptionId', 'tier period')
            .sort({ completedAt: -1 })
            .lean();

        // Transform data for tax report
        const bookingTransactions = bookingPayments.map((payment: any) => ({
            type: 'BOOKING',
            date: payment.completedAt,
            reference: payment.chapaReference,
            customer: payment.userId
                ? `${payment.userId.firstName} ${payment.userId.fatherName}`.trim()
                : 'Unknown',
            customerEmail: payment.userId?.email,
            customerPhone: payment.userId?.phone,
            service: payment.appointmentData?.serviceId?.name || 'N/A',
            appointmentDate: payment.appointmentData?.appointmentDate,
            amount: payment.totalAmount,
            bookingFee: payment.bookingFee,
            debtAmount: payment.debtAmount,
            netRevenue: payment.bookingFee, // Your revenue from booking fee
            status: payment.status
        }));

        const subscriptionTransactions = subscriptionPayments.map((payment: any) => ({
            type: 'SUBSCRIPTION',
            date: payment.completedAt,
            reference: payment.chapaReference,
            customer: payment.userId
                ? `${payment.userId.firstName} ${payment.userId.fatherName}`.trim()
                : 'Unknown',
            customerEmail: payment.userId?.email,
            customerPhone: payment.userId?.phone,
            tier: payment.subscriptionId?.tier || 'N/A',
            period: payment.period,
            amount: payment.amount,
            netRevenue: payment.amount, // Full subscription amount is your revenue
            status: payment.status
        }));

        // Combine all transactions
        const allTransactions = [...bookingTransactions, ...subscriptionTransactions]
            .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

        // Calculate summary statistics
        const summary = {
            totalTransactions: allTransactions.length,
            bookingCount: bookingTransactions.length,
            subscriptionCount: subscriptionTransactions.length,
            totalRevenue: allTransactions.reduce((sum, t) => sum + t.netRevenue, 0),
            bookingRevenue: bookingTransactions.reduce((sum, t) => sum + t.netRevenue, 0),
            subscriptionRevenue: subscriptionTransactions.reduce((sum, t) => sum + t.netRevenue, 0),
            dateRange: {
                start: startDate || 'All time',
                end: endDate || 'Present'
            }
        };

        // Return as CSV or JSON
        if (format === 'csv') {
            return generateCSV(res, allTransactions, summary);
        }

        return res.json({
            success: true,
            summary,
            transactions: allTransactions
        });

    } catch (error: any) {
        console.error('Tax report generation failed:', error);
        return res.status(500).json({
            message: 'Failed to generate tax report',
            error: error.message
        });
    }
};

/**
 * Generate Tax Summary by Month - Aggregated monthly revenue
 * GET /api/admin/tax-summary?year=2024
 */
export const generateTaxSummary = async (req: Request, res: Response) => {
    try {
        const { year = new Date().getFullYear() } = req.query;
        const yearNum = parseInt(year as string);

        // Aggregate booking payments by month
        const yearStart = new Date(yearNum, 0, 1, 0, 0, 0, 0); // Jan 1, 00:00:00
        const yearEnd = new Date(yearNum, 11, 31, 23, 59, 59, 999); // Dec 31, 23:59:59

        const bookingAgg = await Payment.aggregate([
            {
                $match: {
                    status: 'COMPLETED',
                    completedAt: {
                        $gte: yearStart,
                        $lte: yearEnd
                    }
                }
            },
            {
                $group: {
                    _id: {
                        year: { $year: '$completedAt' },
                        month: { $month: '$completedAt' }
                    },
                    count: { $sum: 1 },
                    totalRevenue: { $sum: '$bookingFee' }
                }
            },
            { $sort: { '_id.month': 1 } }
        ]);

        // Aggregate subscription payments by month
        const subscriptionAgg = await SubscriptionPayment.aggregate([
            {
                $match: {
                    status: 'COMPLETED',
                    completedAt: {
                        $gte: yearStart,
                        $lte: yearEnd
                    }
                }
            },
            {
                $group: {
                    _id: {
                        year: { $year: '$completedAt' },
                        month: { $month: '$completedAt' }
                    },
                    count: { $sum: 1 },
                    totalRevenue: { $sum: '$amount' }
                }
            },
            { $sort: { '_id.month': 1 } }
        ]);

        // Combine monthly data
        const monthlyData = [];
        for (let month = 1; month <= 12; month++) {
            const bookingData = bookingAgg.find(d => d._id.month === month);
            const subscriptionData = subscriptionAgg.find(d => d._id.month === month);

            monthlyData.push({
                month: new Date(yearNum, month - 1).toLocaleString('default', { month: 'long' }),
                monthNum: month,
                bookingCount: bookingData?.count || 0,
                bookingRevenue: bookingData?.totalRevenue || 0,
                subscriptionCount: subscriptionData?.count || 0,
                subscriptionRevenue: subscriptionData?.totalRevenue || 0,
                totalRevenue: (bookingData?.totalRevenue || 0) + (subscriptionData?.totalRevenue || 0)
            });
        }

        const yearTotal = monthlyData.reduce((sum, m) => sum + m.totalRevenue, 0);

        return res.json({
            success: true,
            year: yearNum,
            totalRevenue: yearTotal,
            monthlyBreakdown: monthlyData
        });

    } catch (error: any) {
        console.error('Tax summary generation failed:', error);
        return res.status(500).json({
            message: 'Failed to generate tax summary',
            error: error.message
        });
    }
};

// Helper: Generate CSV export
function generateCSV(res: Response, transactions: any[], summary: any) {
    const csvRows = [
        // Header
        ['Type', 'Date', 'Reference', 'Customer', 'Email', 'Phone', 'Description', 'Amount', 'Net Revenue', 'Status'].join(','),

        // Data rows
        ...transactions.map(t => [
            t.type,
            new Date(t.date).toISOString().split('T')[0],
            t.reference,
            `"${t.customer}"`,
            t.customerEmail || '',
            t.customerPhone || '',
            t.type === 'BOOKING' ? `"${t.service} - ${t.appointmentDate}"` : `"${t.tier} - ${t.period}"`,
            t.amount,
            t.netRevenue,
            t.status
        ].join(',')),

        // Summary footer
        '',
        'SUMMARY',
        `Total Transactions,${summary.totalTransactions}`,
        `Total Revenue,${summary.totalRevenue.toFixed(2)} ETB`,
        `Booking Revenue,${summary.bookingRevenue.toFixed(2)} ETB (${summary.bookingCount} transactions)`,
        `Subscription Revenue,${summary.subscriptionRevenue.toFixed(2)} ETB (${summary.subscriptionCount} transactions)`,
        `Date Range,"${summary.dateRange.start} to ${summary.dateRange.end}"`
    ];

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename=tax-report-${Date.now()}.csv`);
    res.send(csvRows.join('\n'));
}
