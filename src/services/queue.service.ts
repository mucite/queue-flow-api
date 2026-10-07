import Appointment from '../models/Appointment.js';
import User from '../models/User.js';
import Service from '../models/Service.js';
import NoShowRecord from '../models/NoShowRecord.js';
import { sendToUser } from '../utils/eventBus.js';
import { sendQueueUpdate } from '../utils/publicQueueBus.js';
import { sendTelegramMessage } from './telegram.service.js';
import { recordNoShow } from './noShow.service.js';
import { NO_SHOW_GRACE_MINUTES } from '../config/env.js';
import { formatTicket } from '../utils/ticket.js';
import { callPoint, deskName } from '../config/categories.js';

class QueueService {
    async serveAppointment(
        appointmentId: string,
        _staffUserId: string,
        deskNumber?: number
    ): Promise<any> {
        const updateData: any = { status: 'SERVING', calledAt: new Date(), $unset: { arrivedAt: 1, onHoldSince: 1 } };
        if (deskNumber) updateData.assignedDeskNumber = deskNumber;

        const appointment = await Appointment.findOneAndUpdate(
            { _id: appointmentId, status: { $in: ['WAITING', 'SCHEDULED'] } },
            updateData,
            { returnDocument: 'after', runValidators: true }
        );

        if (!appointment) {
            const existing = await Appointment.findById(appointmentId);
            if (!existing) throw new Error('Appointment not found');
            throw new Error(`Cannot serve appointment with status: ${existing.status}`);
        }

        sendQueueUpdate(String(appointment.serviceId));

        try {
            const user = await User.findById(appointment.userId).select('telegramChatId preferredLanguage').lean();
            if ((user as any)?.telegramChatId) {
                // Name the place only when there is one, the sector's way (room,
                // chair, office, window); otherwise the number is the call
                const svc = await Service.findById(appointment.serviceId).select('category deskLabels').lean();
                const point = callPoint((svc as any)?.category);
                const n = formatTicket(appointment.queueNumber);
                const desk = appointment.assignedDeskNumber ? deskName((svc as any)?.deskLabels, appointment.assignedDeskNumber) : undefined;
                const Word = point.en.charAt(0).toUpperCase() + point.en.slice(1);
                const tgText = (user as any).preferredLanguage === 'am'
                    ? (desk
                        ? `🔔 <b>ተራዎ ደርሷል!</b>\n\n🎫 የወረፋ ቁጥር <b>${n}</b> → <b>${point.am} ${desk}</b>\nአሁን ወደ ${point.am} ${desk} ${point.amVerb}።`
                        : `🔔 <b>ተራዎ ደርሷል!</b>\n\n🎫 የወረፋ ቁጥር <b>${n}</b>\nእባክዎ አሁን ይቅረቡ።`)
                    : (desk
                        ? `🔔 <b>It's Your Turn!</b>\n\n🎫 Queue number <b>${n}</b> → ${Word} <b>${desk}</b>\nPlease go to ${point.en} ${desk} now.`
                        : `🔔 <b>It's Your Turn!</b>\n\n🎫 Queue number <b>${n}</b>\nPlease come in now.`);
                await sendTelegramMessage((user as any).telegramChatId, tgText, 'HTML');
            }
        } catch (err: any) {
            console.error('[Queue TG] Serve notification error:', err.message);
        }

        return appointment;
    }

    /**
     * The called customer came up to the counter. Only a number being served
     * can arrive; marking it twice keeps the first time.
     */
    async markArrived(appointmentId: string): Promise<any> {
        const appointment = await Appointment.findOneAndUpdate(
            { _id: appointmentId, status: 'SERVING', arrivedAt: { $exists: false } },
            { arrivedAt: new Date() },
            { returnDocument: 'after', runValidators: true }
        );

        if (!appointment) {
            const existing = await Appointment.findById(appointmentId);
            if (!existing) throw new Error('Appointment not found');
            if (existing.status === 'SERVING') return existing;
            throw new Error(`Cannot mark arrived with status: ${existing.status}`);
        }

        sendQueueUpdate(String(appointment.serviceId));
        return appointment;
    }

    /**
     * The customer steps away mid-visit and will be back (a clinic sends them
     * for a blood test). Off the TV and out of the line until staff call them
     * back, which they do by serving them directly.
     */
    async holdAppointment(appointmentId: string): Promise<any> {
        const appointment = await Appointment.findOneAndUpdate(
            { _id: appointmentId, status: { $in: ['WAITING', 'SERVING'] } },
            { status: 'WAITING', onHoldSince: new Date(), $unset: { assignedDeskNumber: 1, calledAt: 1, arrivedAt: 1 } },
            { returnDocument: 'after', runValidators: true }
        );

        if (!appointment) {
            const existing = await Appointment.findById(appointmentId);
            if (!existing) throw new Error('Appointment not found');
            throw new Error(`Cannot put on hold with status: ${existing.status}`);
        }

        sendQueueUpdate(String(appointment.serviceId));
        return appointment;
    }

    async completeAppointment(appointmentId: string): Promise<any> {
        const appointment = await Appointment.findOneAndUpdate(
            { _id: appointmentId, status: { $in: ['SERVING', 'WAITING'] } },
            { status: 'COMPLETED' },
            { returnDocument: 'after', runValidators: true }
        );

        if (!appointment) {
            const existing = await Appointment.findById(appointmentId);
            if (!existing) throw new Error('Appointment not found');
            throw new Error(`Cannot complete appointment with status: ${existing.status}`);
        }

        if (appointment.userId) await User.findByIdAndUpdate(appointment.userId, { $inc: { completedAppointments: 1 } });
        sendQueueUpdate(String(appointment.serviceId));
        return appointment;
    }

    async missAppointment(appointmentId: string): Promise<any> {
        const appt = await Appointment.findById(appointmentId);
        if (!appt) throw new Error('Appointment not found');

        // A kiosk ticket can be called before its estimated time, so its grace
        // runs from the call
        const appointmentTime = new Date(appt.bookingType === 'WALK_IN' && appt.calledAt ? appt.calledAt : appt.appointmentDate).getTime();
        const graceMs = NO_SHOW_GRACE_MINUTES * 60 * 1000;
        if (Number.isFinite(appointmentTime) && Date.now() < appointmentTime + graceMs) {
            throw new Error(`Cannot mark as missed until ${NO_SHOW_GRACE_MINUTES} minutes after the appointment time`);
        }

        const appointment = await Appointment.findOneAndUpdate(
            { _id: appointmentId, status: { $in: ['SCHEDULED', 'WAITING', 'SERVING'] } },
            { status: 'MISSED', noShowRecorded: true },
            { returnDocument: 'after', runValidators: true }
        );

        if (!appointment) {
            const existing = await Appointment.findById(appointmentId);
            if (!existing) throw new Error('Appointment not found');
            throw new Error(`Cannot mark as missed with status: ${existing.status}`);
        }

        const result = await recordNoShow(appointment._id as any, 'STAFF_MARKED');

        sendToUser(String(appointment.userId), 'no-show-recorded', {
            appointmentId: appointment._id,
            count: result.count,
            warned: result.warned,
            blocked: result.blocked,
        });
        sendQueueUpdate(String(appointment.serviceId));

        return appointment;
    }

    async requeueAppointment(appointmentId: string): Promise<any> {
        const appointment = await Appointment.findOneAndUpdate(
            { _id: appointmentId, status: { $in: ['WAITING', 'SERVING'] } },
            { status: 'WAITING', rejoinedAt: new Date(), $unset: { assignedDeskNumber: 1, calledAt: 1, arrivedAt: 1, onHoldSince: 1 } },
            { returnDocument: 'after', runValidators: true }
        );

        if (!appointment) {
            const existing = await Appointment.findById(appointmentId);
            if (!existing) throw new Error('Appointment not found');
            throw new Error('Appointment cannot be requeued from this status');
        }

        sendQueueUpdate(String(appointment.serviceId));
        return appointment;
    }

    async reactivateAppointment(appointmentId: string, staffUserId: string, reason?: string): Promise<any> {
        const appointment = await Appointment.findOneAndUpdate(
            { _id: appointmentId, status: { $in: ['MISSED', 'MISSED_TIMEOUT', 'MISSED_EXPIRED'] } },
            {
                status: 'WAITING',
                noShowRecorded: false,
                rejoinedAt: new Date(),
                $unset: { cancelledByRole: 1, cancelledAt: 1, assignedDeskNumber: 1, calledAt: 1, arrivedAt: 1, onHoldSince: 1 },
            },
            { returnDocument: 'after', runValidators: true }
        );

        if (!appointment) {
            const existing = await Appointment.findById(appointmentId);
            if (!existing) throw new Error('Appointment not found');
            throw new Error(`Cannot reactivate appointment with status: ${existing.status}`);
        }

        const record = await NoShowRecord.findOneAndUpdate(
            { appointmentId: appointment._id, forgiven: false },
            {
                forgiven: true,
                forgivenAt: new Date(),
                forgivenBy: staffUserId,
                forgivenReason: reason || 'Appointment reactivated',
            },
            { new: true }
        );

        if (record) {
            if (appointment.userId) await User.findByIdAndUpdate(appointment.userId, { $inc: { missedAppointments: -1 } });
        }

        sendToUser(String(appointment.userId), 'appointment-reactivated', {
            appointmentId: appointment._id,
        });
        sendQueueUpdate(String(appointment.serviceId));

        return appointment;
    }

    async validateStaffAccess(staffUserId: string, appointmentId: string, role?: string): Promise<boolean> {
        if (role === 'PROVIDER') {
            const appointment = await Appointment.findById(appointmentId).select('serviceId').lean();
            if (!appointment) return false;
            const service = await Service.findById(appointment.serviceId).select('providerUserId').lean();
            return !!service && String(service.providerUserId) === String(staffUserId);
        }

        const [staff, appointment] = await Promise.all([
            User.findById(staffUserId).select('assignedServiceId assignedServiceIds'),
            Appointment.findById(appointmentId).select('serviceId')
        ]);
        if (!staff || !appointment) return false;

        const serviceIds = Array.isArray(staff.assignedServiceIds) && staff.assignedServiceIds.length > 0
            ? staff.assignedServiceIds.map(id => String(id))
            : (staff.assignedServiceId ? [String(staff.assignedServiceId)] : []);

        return serviceIds.includes(String(appointment.serviceId));
    }
}

export const queueService = new QueueService();
