import { Types } from 'mongoose';
import NoShowPolicy from '../models/NoShowPolicy.js';
import NoShowRecord from '../models/NoShowRecord.js';
import CustomerBlock from '../models/CustomerBlock.js';
import User from '../models/User.js';
import Service from '../models/Service.js';
import Appointment from '../models/Appointment.js';
import { sendTelegramMessage } from './telegram.service.js';

type ObjectIdLike = Types.ObjectId | string;

interface NoShowResult {
    recorded: boolean;
    count: number;
    warned: boolean;
    blocked: boolean;
    blockedUntil?: Date;
}

export const getOrCreatePolicy = async (providerId: ObjectIdLike) => {
    let policy = await NoShowPolicy.findOne({ providerId });
    if (!policy) {
        policy = await NoShowPolicy.create({ providerId });
    }
    return policy;
};

export const recordNoShow = async (appointmentId: ObjectIdLike, source: 'AUTO_TIMEOUT' | 'STAFF_MARKED'): Promise<NoShowResult> => {
    const appointment = await Appointment.findById(appointmentId).lean();
    if (!appointment) return { recorded: false, count: 0, warned: false, blocked: false };

    const service = await Service.findById(appointment.serviceId).select('providerUserId').lean();
    if (!service?.providerUserId) return { recorded: false, count: 0, warned: false, blocked: false };

    const providerId = service.providerUserId;
    const customerId = appointment.userId;

    // The shared no-phone walk-in stands for many different people; counting
    // their no-shows together would end up blocking every one of them
    const customer = await User.findById(customerId).select('isWalkInPlaceholder').lean();
    if (customer?.isWalkInPlaceholder) return { recorded: false, count: 0, warned: false, blocked: false };

    try {
        await NoShowRecord.create({
            providerId,
            customerId,
            appointmentId: appointment._id,
            serviceId: appointment.serviceId,
            source,
        });
    } catch (err: any) {
        if (err.code !== 11000) throw err;
        const count = await countActiveNoShowsInWindow(providerId, customerId, 90);
        return { recorded: false, count, warned: false, blocked: !!(await findActiveBlock(providerId, customerId)) };
    }

    const policy = await getOrCreatePolicy(providerId);

    if (!policy.enabled) {
        await User.findByIdAndUpdate(customerId, { $inc: { missedAppointments: 1 } });
        return { recorded: true, count: 0, warned: false, blocked: false };
    }

    const count = await countActiveNoShowsInWindow(providerId, customerId, policy.rollingWindowDays);

    let warned = false;
    let blocked = false;
    let blockedUntil: Date | undefined;

    if (count >= policy.blockAtCount) {
        blockedUntil = new Date(Date.now() + policy.blockDurationDays * 24 * 60 * 60 * 1000);
        const existing = await findActiveBlock(providerId, customerId);
        if (!existing) {
            await CustomerBlock.create({
                providerId,
                customerId,
                blockedAt: new Date(),
                blockedUntil,
                reason: 'NO_SHOW_THRESHOLD',
                triggerCount: count,
            });
            blocked = true;
        } else {
            blocked = true;
            blockedUntil = existing.blockedUntil;
        }
    } else if (count >= policy.warnAtCount && policy.sendSmsWarning) {
        // Telegram only: an SMS warning costs money on every no-show and was
        // cut as non-essential. Customers without Telegram see the in-app event.
        const customer = await User.findById(customerId).select('telegramChatId firstName').lean() as any;
        if (customer?.telegramChatId) {
            try {
                warned = await sendTelegramMessage(
                    customer.telegramChatId,
                    `${customer.firstName}, you have ${count} no-shows with this business. After ${policy.blockAtCount}, you will be blocked from booking for ${policy.blockDurationDays} days.`
                );
            } catch (tgErr) {
                console.error('[NoShow] Telegram warning failed:', tgErr);
            }
        }
    }

    await User.findByIdAndUpdate(customerId, { $inc: { missedAppointments: 1 } });

    return { recorded: true, count, warned, blocked, blockedUntil };
};

const countActiveNoShowsInWindow = async (
    providerId: ObjectIdLike,
    customerId: ObjectIdLike,
    windowDays: number
): Promise<number> => {
    const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
    return NoShowRecord.countDocuments({
        providerId,
        customerId,
        forgiven: false,
        recordedAt: { $gte: since },
    });
};

const findActiveBlock = async (providerId: ObjectIdLike, customerId: ObjectIdLike) => {
    return CustomerBlock.findOne({
        providerId,
        customerId,
        liftedAt: null,
        blockedUntil: { $gt: new Date() },
    });
};

export const isCustomerBlockedForProvider = async (providerId: ObjectIdLike, customerId: ObjectIdLike): Promise<boolean> => {
    const block = await findActiveBlock(providerId, customerId);
    return !!block;
};

export const liftBlock = async (blockId: ObjectIdLike, adminId: ObjectIdLike, reason?: string) => {
    return CustomerBlock.findByIdAndUpdate(
        blockId,
        { liftedAt: new Date(), liftedBy: adminId, liftReason: reason },
        { new: true }
    );
};

export const forgiveNoShow = async (recordId: ObjectIdLike, adminId: ObjectIdLike, reason?: string) => {
    return NoShowRecord.findByIdAndUpdate(
        recordId,
        { forgiven: true, forgivenAt: new Date(), forgivenBy: adminId, forgivenReason: reason },
        { new: true }
    );
};