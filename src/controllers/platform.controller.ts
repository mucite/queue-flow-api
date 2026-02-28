import { Request, Response } from 'express';
import Appointment from '../models/Appointment.js';
import PlatformWithdrawal from '../models/PlatformWithdrawal.js';

const parsePeriod = (period: string) => {
    const [yearStr, monthStr] = period.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    if (!year || !month || month < 1 || month > 12) return null;
    const start = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0));
    const end = new Date(Date.UTC(year, month, 1, 0, 0, 0));
    return { start, end };
};

const parseDateRange = (
    period: string | undefined,
    startDate: string | undefined,
    endDate: string | undefined
): { start: Date; end: Date } | null => {
    if (startDate && endDate) {
        const start = new Date(startDate);
        const end = new Date(endDate);
        if (isNaN(start.getTime()) || isNaN(end.getTime())) return null;
        return { start, end };
    }
    if (period) return parsePeriod(period);
    return null;
};

export const platformEarnings = async (req: Request, res: Response) => {
    try {
        const { period, startDate, endDate } = req.query;
        const parsed = parseDateRange(period as string, startDate as string, endDate as string);
        if (!parsed) return res.status(400).json({ message: 'period (YYYY-MM) or startDate+endDate required' });

        const results = await Appointment.aggregate([
            {
                $match: {
                    platformWithdrawalStatus: { $ne: 'PAID' },
                    appointmentDate: { $gte: parsed.start.toISOString(), $lt: parsed.end.toISOString() }
                }
            },
            {
                $group: {
                    _id: null,
                    bookingFees: {
                        $sum: {
                            $cond: [
                                { $eq: [{ $ifNull: ['$bookingFeeStatus', 'PAID'] }, 'PAID'] },
                                '$bookingFee',
                                0
                            ]
                        }
                    },
                    noShowPlatform: { $sum: '$platformShare' },
                    count: { $sum: 1 }
                }
            }
        ]);

        const summary = results[0] || { bookingFees: 0, noShowPlatform: 0, count: 0 };
        const total = summary.bookingFees + summary.noShowPlatform;
        res.json({ period, ...summary, total });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const markPlatformWithdrawn = async (req: Request, res: Response) => {
    try {
        const { period, startDate, endDate, label } = req.body;
        const parsed = parseDateRange(period, startDate, endDate);
        if (!parsed) return res.status(400).json({ message: 'period (YYYY-MM) or startDate+endDate required' });
        const periodLabel: string = label || period || startDate;

        const results = await Appointment.aggregate([
            {
                $match: {
                    platformWithdrawalStatus: { $ne: 'PAID' },
                    appointmentDate: { $gte: parsed.start.toISOString(), $lt: parsed.end.toISOString() },
                    bookingFeeStatus: { $ne: 'PENDING' }
                }
            },
            {
                $group: {
                    _id: null,
                    bookingFees: {
                        $sum: {
                            $cond: [
                                { $eq: [{ $ifNull: ['$bookingFeeStatus', 'PAID'] }, 'PAID'] },
                                '$bookingFee',
                                0
                            ]
                        }
                    },
                    noShowPlatform: { $sum: '$platformShare' }
                }
            }
        ]);

        const summary = results[0] || { bookingFees: 0, noShowPlatform: 0 };
        const total = summary.bookingFees + summary.noShowPlatform;

        await Appointment.updateMany(
            {
                platformWithdrawalStatus: { $ne: 'PAID' },
                appointmentDate: { $gte: parsed.start.toISOString(), $lt: parsed.end.toISOString() },
                bookingFeeStatus: { $ne: 'PENDING' }
            },
            { $set: { platformWithdrawalStatus: 'PAID' } }
        );

        const withdrawal = await PlatformWithdrawal.create({
            period: periodLabel,
            amount: total,
            paidBy: (req as any).user?.id
        });

        res.json(withdrawal);
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};
