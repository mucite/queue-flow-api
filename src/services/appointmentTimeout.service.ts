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

    const candidates = await Appointment.find({
        status: { $in: ['WAITING', 'SCHEDULED'] },
        appointmentDate: { $lt: cutoff },
        noShowRecorded: { $ne: true },
        // Came in and stepped away (sent for a test): not a no-show
        onHoldSince: { $exists: false },
    }).lean();

    // A busy day runs late, and people wait in the room past their time. Only
    // count someone as gone once the queue has passed them: staff called a
    // higher number after this person's time had come (or after they came
    // back into the line). Call next always takes
    // the lowest number that is due, so that only happens when they were
    // skipped. Earlier days are over either way.
    const addisDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa' }).format(new Date(iso));
    const today = addisDay(new Date().toISOString());
    const passed = await Promise.all(candidates.map(a =>
        addisDay(a.appointmentDate) !== today ||
        Appointment.exists({
            serviceId: a.serviceId,
            queueNumber: { $gt: a.queueNumber },
            // A priority patient (elderly, emergency...) called ahead of the
            // line has not passed anyone over
            priority: { $exists: false },
            calledAt: { $gt: new Date(Math.max(Date.parse(a.appointmentDate), a.rejoinedAt ? new Date(a.rejoinedAt).getTime() : 0)) },
        }).then(Boolean)
    ));
    const expired = candidates.filter((_, i) => passed[i]);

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
