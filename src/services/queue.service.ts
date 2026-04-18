import Appointment from '../models/Appointment.js';
import User from '../models/User.js';
import { sendToUser } from '../utils/eventBus.js';
import { sendQueueUpdate } from '../utils/publicQueueBus.js';
import { sendTelegramMessage } from './telegram.service.js';
import { recordNoShow } from './noShow.service.js';

export class QueueService {
    async serveAppointment(
        appointmentId: string,
        _staffUserId: string,
        deskNumber?: number
    ): Promise<any> {
        const appt = await Appointment.findById(appointmentId);
        if (!appt) throw new Error('Appointment not found');

        const appointmentTime = new Date(appt.appointmentDate).getTime();
        if (Number.isFinite(appointmentTime) && Date.now() < appointmentTime) {
            throw new Error('Cannot serve before scheduled time');
        }

        const updateData: any = { status: 'SERVING' };
        if (deskNumber) updateData.assignedDeskNumber = deskNumber;

        const appointment = await Appointment.findOneAndUpdate(
            { _id: appointmentId, status: 'WAITING' },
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
            const user = await User.findById(appointment.userId).select('telegramChatId').lean();
            if ((user as any)?.telegramChatId) {
                const pad = (n: number) => String(n).padStart(3, '0');
                const tgText = `🔔 <b>It's Your Turn!</b>\n\n🎫 Queue #<b>${pad(appointment.queueNumber)}</b>\nPlease come to the service desk now.`;
                await sendTelegramMessage((user as any).telegramChatId, tgText, 'HTML');
            }
        } catch (err: any) {
            console.error('[Queue TG] Serve notification error:', err.message);
        }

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

        await User.findByIdAndUpdate(appointment.userId, { $inc: { completedAppointments: 1 } });
        sendQueueUpdate(String(appointment.serviceId));
        return appointment;
    }

    async missAppointment(appointmentId: string): Promise<any> {
        const appt = await Appointment.findById(appointmentId);
        if (!appt) throw new Error('Appointment not found');

        const appointmentTime = new Date(appt.appointmentDate).getTime();
        if (Number.isFinite(appointmentTime) && Date.now() < appointmentTime) {
            throw new Error('Cannot mark as missed before appointment time');
        }

        const appointment = await Appointment.findOneAndUpdate(
            { _id: appointmentId, status: { $in: ['WAITING', 'SERVING'] } },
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
            { status: 'WAITING', $unset: { assignedDeskNumber: 1 } },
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

    async validateStaffAccess(staffUserId: string, appointmentId: string): Promise<boolean> {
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
