import { Request, Response } from 'express';
import Payment from '../models/Payment.js';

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
                const startDateObj = new Date(startDate as string);
                startDateObj.setHours(0, 0, 0, 0);
                dateFilter.completedAt.$gte = startDateObj;
            }
            if (endDate) {
                const endDateObj = new Date(endDate as string);
                endDateObj.setHours(23, 59, 59, 999);
                dateFilter.completedAt.$lte = endDateObj;
            }
        }

        // Fetch all completed booking payments
        const bookingPayments = await Payment.find(dateFilter)
            .populate('userId', 'firstName fatherName email phone')
            .populate('appointmentData.serviceId', 'name category')
            .sort({ completedAt: -1 })
            .lean();

        const transactions = bookingPayments.map((payment: any) => ({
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
            netRevenue: payment.bookingFee,
            status: payment.status
        }));

        const summary = {
            totalTransactions: transactions.length,
            totalRevenue: transactions.reduce((sum, t) => sum + t.netRevenue, 0),
            dateRange: {
                start: startDate || 'All time',
                end: endDate || 'Present'
            }
        };

        if (format === 'csv') {
            return generateCSV(res, transactions, summary);
        }

        return res.json({
            success: true,
            summary,
            transactions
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

        const yearStart = new Date(yearNum, 0, 1, 0, 0, 0, 0);
        const yearEnd = new Date(yearNum, 11, 31, 23, 59, 59, 999);

        const bookingAgg = await Payment.aggregate([
            {
                $match: {
                    status: 'COMPLETED',
                    completedAt: { $gte: yearStart, $lte: yearEnd }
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

        const monthlyData = [];
        for (let month = 1; month <= 12; month++) {
            const bookingData = bookingAgg.find(d => d._id.month === month);
            monthlyData.push({
                month: new Date(yearNum, month - 1).toLocaleString('en-US', {
                    month: 'long',
                    timeZone: 'Africa/Addis_Ababa'
                }),
                monthNum: month,
                bookingCount: bookingData?.count || 0,
                totalRevenue: bookingData?.totalRevenue || 0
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
        ['Type', 'Date', 'Reference', 'Customer', 'Email', 'Phone', 'Service', 'Appointment Date', 'Amount', 'Net Revenue', 'Status'].join(','),
        ...transactions.map(t => [
            t.type,
            new Date(t.date).toISOString().split('T')[0],
            t.reference,
            `"${t.customer}"`,
            t.customerEmail || '',
            t.customerPhone || '',
            `"${t.service}"`,
            t.appointmentDate || '',
            t.amount,
            t.netRevenue,
            t.status
        ].join(',')),
        '',
        'SUMMARY',
        `Total Transactions,${summary.totalTransactions}`,
        `Total Revenue,${summary.totalRevenue.toFixed(2)} ETB`,
        `Date Range,"${summary.dateRange.start} to ${summary.dateRange.end}"`
    ];

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename=tax-report-${Date.now()}.csv`);
    res.send(csvRows.join('\n'));
}