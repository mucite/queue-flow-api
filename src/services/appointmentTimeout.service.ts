import Appointment from '../models/Appointment.js';
import { logAudit } from '../utils/audit.js';
import { sendToUser } from '../utils/eventBus.js';
import { recordNoShow } from './noShow.service.js';
import { NO_SHOW_MARK_AFTER_MINUTES } from '../config/env.js';

interface TimeoutStats {
    missedCount: number;
    blockedCount: number;
    warnedCount: number;
}

export const processAppointmentTimeouts = async (): Promise<TimeoutStats> => {
    const cutoff = new Date(Date.now() - NO_SHOW_MARK_AFTER_MINUTES * 60 * 1000).toISOString();

    const expired = await Appointment.find({
        status: { $in: ['WAITING', 'SCHEDULED'] },
        appointmentDate: { $lt: cutoff },
        noShowRecorded: { $ne: true },
    }).lean();

    if (expired.length === 0) {
        return { missedCount: 0, blockedCount: 0, warnedCount: 0 };
    }

    const now = new Date();
    const ids = expired.map(a => a._id);

    await Appointment.updateMany(
        { _id: { $in: ids } },
        { $set: { status: 'MISSED_TIMEOUT', cancelledByRole: 'SYSTEM', cancelledAt: now, noShowRecorded: true } }
    );

    let blockedCount = 0;
    let warnedCount = 0;

    for (const appt of expired) {
        try {
            const result = await recordNoShow(appt._id as any, 'AUTO_TIMEOUT');
            if (result.blocked) blockedCount++;
            if (result.warned) warnedCount++;

            sendToUser(String(appt.userId), 'no-show-recorded', {
                appointmentId: appt._id,
                count: result.count,
                warned: result.warned,
                blocked: result.blocked,
                reason: `Auto no-show after ${NO_SHOW_MARK_AFTER_MINUTES} minutes`,
            });
        } catch (err: any) {
            console.error(`[Timeout] No-show record failed for ${appt._id}:`, err.message);
        }

        try {
            await logAudit({
                userId: appt.userId,
                userRole: 'SYSTEM',
                action: 'APPOINTMENT_MISS',
                resource: 'Appointment',
                resourceId: appt._id,
                details: { reason: `Auto timeout (${NO_SHOW_MARK_AFTER_MINUTES}min past appointment time)` },
                status: 'SUCCESS',
            });
        } catch {
            // audit failure must not block processing
        }
    }

    console.log(`[Appointment Timeout] Processed ${expired.length} (blocked: ${blockedCount}, warned: ${warnedCount})`);
    return { missedCount: expired.length, blockedCount, warnedCount };
};
