import { Request, Response } from 'express';
import Appointment from '../models/Appointment.js';
import ProviderPayout from '../models/ProviderPayout.js';
import Service from '../models/Service.js';
import User from '../models/User.js';
import mongoose from 'mongoose';

const parsePeriod = (period: string) => {
    const [yearStr, monthStr] = period.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    if (!year || !month || month < 1 || month > 12) return null;
    const start = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0));
    const end = new Date(Date.UTC(year, month, 1, 0, 0, 0));
    return { start, end };
};

// Accept either Gregorian period (YYYY-MM) or explicit startDate/endDate (ISO strings)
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

export const payoutPreview = async (req: Request, res: Response) => {
    try {
        const { period, startDate, endDate } = req.query;
        const parsed = parseDateRange(period as string, startDate as string, endDate as string);
        if (!parsed) return res.status(400).json({ message: 'period (YYYY-MM) or startDate+endDate required' });

        const results = await Appointment.aggregate([
            {
                $match: {
                    providerShare: { $gt: 0 },
                    payoutStatus: { $ne: 'PAID' },
                    appointmentDate: { $gte: parsed.start.toISOString(), $lt: parsed.end.toISOString() }
                }
            },
            {
                $group: {
                    _id: '$serviceId',
                    amount: { $sum: '$providerShare' },
                    appointmentCount: { $sum: 1 }
                }
            }
        ]);

        const serviceIds = results.map(r => r._id);
        const services = await Service.find({ _id: { $in: serviceIds } })
            .populate('providerUserId', 'payoutMethod payoutAccountName payoutAccountNumber payoutMobileName payoutMobilePhone');
        const serviceMap = new Map(services.map(s => [s._id.toString(), s]));

        const payload = results.map(r => {
            const service = serviceMap.get(r._id.toString());
            const providerUser = (service as any)?.providerUserId;
            const providerDebt = providerUser?.providerDebt || 0;
            const grossAmount = r.amount;
            const netAmount = Math.max(0, grossAmount - providerDebt);
            return {
                serviceId: r._id,
                providerName: service?.providerName || 'N/A',
                serviceName: service?.name || 'N/A',
                subCity: service?.subCity || '',
                woreda: service?.woreda || '',
                payoutMethod: providerUser?.payoutMethod,
                payoutAccountName: providerUser?.payoutAccountName,
                payoutAccountNumber: providerUser?.payoutAccountNumber,
                payoutMobileName: providerUser?.payoutMobileName,
                payoutMobilePhone: providerUser?.payoutMobilePhone,
                grossAmount,           // Total before debt deduction
                providerDebt,          // Pending penalty deduction
                amount: netAmount,     // Actual amount to transfer
                appointmentCount: r.appointmentCount
            };
        });

        res.json({ period, items: payload });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const payoutMarkPaid = async (req: Request, res: Response) => {
    try {
        const { period, startDate, endDate, label, serviceId } = req.body;
        if (!serviceId) return res.status(400).json({ message: 'serviceId is required' });
        const parsed = parseDateRange(period, startDate, endDate);
        if (!parsed) return res.status(400).json({ message: 'period (YYYY-MM) or startDate+endDate required' });
        const periodLabel: string = label || period || startDate;

        const serviceObjectId = new mongoose.Types.ObjectId(String(serviceId));
        const aggregate = await Appointment.aggregate([
            {
                $match: {
                    serviceId: serviceObjectId,
                    providerShare: { $gt: 0 },
                    payoutStatus: { $ne: 'PAID' },
                    appointmentDate: { $gte: parsed.start.toISOString(), $lt: parsed.end.toISOString() }
                }
            },
            {
                $group: {
                    _id: '$serviceId',
                    amount: { $sum: '$providerShare' },
                    appointmentCount: { $sum: 1 }
                }
            }
        ]);

        if (aggregate.length === 0) {
            return res.json({ message: 'No payouts to mark as paid' });
        }

        const { amount: grossAmount, appointmentCount } = aggregate[0];

        // Deduct provider penalty debt from payout amount
        const serviceDoc = await Service.findById(serviceId).populate<{ providerUserId: { _id: mongoose.Types.ObjectId; providerDebt: number } }>('providerUserId', 'providerDebt');
        const providerDebt = serviceDoc?.providerUserId?.providerDebt || 0;
        const netAmount = Math.max(0, grossAmount - providerDebt);

        await Appointment.updateMany(
            {
                serviceId: serviceObjectId,
                providerShare: { $gt: 0 },
                payoutStatus: { $ne: 'PAID' },
                appointmentDate: { $gte: parsed.start.toISOString(), $lt: parsed.end.toISOString() }
            },
            { $set: { payoutStatus: 'PAID' } }
        );

        // Zero out the provider's accumulated debt now that it has been deducted
        if (serviceDoc?.providerUserId?._id && providerDebt > 0) {
            await User.findByIdAndUpdate(serviceDoc.providerUserId._id, { $set: { providerDebt: 0 } });
        }

        const payout = await ProviderPayout.create({
            serviceId,
            period: periodLabel,
            amount: netAmount,
            appointmentCount,
            status: 'PAID',
            paidBy: (req as any).user?.id
        });

        res.json({ ...payout.toObject(), grossAmount, providerDebt, netAmount });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const payoutLineItems = async (req: Request, res: Response) => {
    try {
        const { period, startDate, endDate, serviceId } = req.query;
        const parsed = parseDateRange(period as string, startDate as string, endDate as string);
        if (!parsed) return res.status(400).json({ message: 'period (YYYY-MM) or startDate+endDate required' });

        const query: any = {
            providerShare: { $gt: 0 },
            payoutStatus: { $ne: 'PAID' },
            appointmentDate: { $gte: parsed.start.toISOString(), $lt: parsed.end.toISOString() }
        };
        if (serviceId) query.serviceId = serviceId;

        const list = await Appointment.find(query)
            .sort({ appointmentDate: 1 })
            .select('appointmentDate queueNumber providerShare platformShare penaltyType status serviceId')
            .populate('serviceId', 'name providerName subCity woreda');

        res.json({ period, items: list });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

export const settlementBalance = async (req: Request, res: Response) => {
    try {
        const { period, startDate, endDate } = req.query;
        const parsed = parseDateRange(period as string, startDate as string, endDate as string);
        if (!parsed) return res.status(400).json({ message: 'period (YYYY-MM) or startDate+endDate required' });

        // Get all providers with their services in one query
        const providers = await User.aggregate([
            { $match: { role: 'PROVIDER' } },
            {
                $lookup: {
                    from: 'services',
                    localField: '_id',
                    foreignField: 'providerUserId',
                    as: 'services'
                }
            },
            { $project: { _id: 1, firstName: 1, fatherName: 1, businessName: 1, services: { _id: 1, name: 1, subCity: 1, woreda: 1 } } }
        ]);

        // Get all relevant appointments in one query for performance
        const appointments = await Appointment.find(
            {
                appointmentDate: { $gte: parsed.start.toISOString(), $lt: parsed.end.toISOString() }
            }
        ).lean() as Array<any>;

        const balances = [];

        for (const provider of providers) {
            if (provider.services.length === 0) continue;

            const serviceIds = new Set(provider.services.map((s: any) => s._id.toString()));
            const serviceBalances: any[] = [];
            let totalPlatformOweProvider = 0;
            let totalProviderOwePlatform = 0;

            // Calculate balances from already-fetched appointments
            const serviceMap = new Map<string, { platformOweProvider: number; providerOwePlatform: number }>();

            for (const appt of appointments) {
                const serviceId = appt.serviceId?.toString();
                if (!serviceId || !serviceIds.has(serviceId)) continue;

                if (!serviceMap.has(serviceId)) {
                    serviceMap.set(serviceId, { platformOweProvider: 0, providerOwePlatform: 0 });
                }

                const balance = serviceMap.get(serviceId)!;

                // Platform owes provider (unpaid appointments)
                if ((appt.providerShare || 0) > 0 && appt.payoutStatus !== 'PAID') {
                    balance.platformOweProvider += appt.providerShare || 0;
                }

                // Provider owes platform (unpaid penalties)
                if (appt.penaltyType && appt.status !== 'CANCELLED') {
                    balance.providerOwePlatform += appt.platformShare || 0;
                }
            }

            // Build service-level results
            for (const service of provider.services) {
                const serviceId = service._id.toString();
                const balance = serviceMap.get(serviceId) || { platformOweProvider: 0, providerOwePlatform: 0 };

                if (balance.platformOweProvider > 0 || balance.providerOwePlatform > 0) {
                    serviceBalances.push({
                        serviceId,
                        serviceName: service.name,
                        subCity: service.subCity,
                        woreda: service.woreda,
                        platformOweProvider: balance.platformOweProvider,
                        providerOwePlatform: balance.providerOwePlatform,
                        netBalance: balance.platformOweProvider - balance.providerOwePlatform
                    });

                    totalPlatformOweProvider += balance.platformOweProvider;
                    totalProviderOwePlatform += balance.providerOwePlatform;
                }
            }

            if (serviceBalances.length > 0) {
                balances.push({
                    providerId: provider._id.toString(),
                    providerName: `${provider.firstName} ${provider.fatherName}`,
                    businessName: provider.businessName || undefined,
                    platformOweProvider: totalPlatformOweProvider,
                    providerOwePlatform: totalProviderOwePlatform,
                    netBalance: totalPlatformOweProvider - totalProviderOwePlatform,
                    services: serviceBalances
                });
            }
        }

        res.json({ period, items: balances });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};
