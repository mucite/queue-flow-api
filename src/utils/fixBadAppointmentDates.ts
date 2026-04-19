import Appointment from '../models/Appointment.js';
import AppointmentSlot from '../models/AppointmentSlot.js';

// One-time migration: earlier versions stored appointmentDate as the output of
// Date.prototype.toString() ("Mon Apr 20 2026 11:00:00 GMT+0000 ...") because
// a validator pre-coerced the string to a Date and Mongoose's String schema
// then fell back to toString(). Those values don't match ISO range filters.
// Idempotent — a second run finds nothing.
const BAD_PREFIX = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) /;

export async function fixBadAppointmentDates(): Promise<void> {
    const [appts, slots] = await Promise.all([
        Appointment.find({ appointmentDate: BAD_PREFIX }).select('_id appointmentDate').lean(),
        AppointmentSlot.find({ appointmentDate: BAD_PREFIX }).select('_id appointmentDate').lean(),
    ]);

    if (appts.length === 0 && slots.length === 0) return;

    let apptFixed = 0;
    for (const doc of appts as Array<{ _id: any; appointmentDate: string }>) {
        const iso = new Date(doc.appointmentDate).toISOString();
        await Appointment.updateOne({ _id: doc._id }, { $set: { appointmentDate: iso } });
        apptFixed++;
    }

    let slotFixed = 0;
    for (const doc of slots as Array<{ _id: any; appointmentDate: string }>) {
        const iso = new Date(doc.appointmentDate).toISOString();
        await AppointmentSlot.updateOne({ _id: doc._id }, { $set: { appointmentDate: iso } });
        slotFixed++;
    }

    console.log(`[fixBadAppointmentDates] normalized ${apptFixed} appointments, ${slotFixed} slots`);
}
