import Appointment from '../models/Appointment';
import User from '../models/User';
import WalletTransaction from '../models/WalletTransaction';
import { sendToUser } from '../utils/eventBus';
import { logAudit } from '../utils/audit';

interface TimeoutStats {
    softReminders: number;
    hardTimeouts: number;
    oldCleanups: number;
    totalRefunded: number;
}

/**
 * Auto-refund system for appointments that have timed out
 *
 * Tier 1 (30 min): Soft reminder to staff
 * Tier 2 (3 hours): Hard timeout with auto-refund
 * Tier 3 (Next day): Old appointment cleanup
 */
export const processAppointmentTimeouts = async (): Promise<TimeoutStats> => {
    const stats: TimeoutStats = {
        softReminders: 0,
        hardTimeouts: 0,
        oldCleanups: 0,
        totalRefunded: 0
    };

    const now = new Date();
    const nowISO = now.toISOString();
    const thirtyMinutesAgo = new Date(now.getTime() - 30 * 60 * 1000).toISOString();
    const threeHoursAgo = new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString();
    const yesterdayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toISOString();

    // Find all WAITING appointments with HELD money
    const waitingAppointments = await Appointment.find({
        status: 'WAITING',
        paymentStatus: 'HELD',
        appointmentDate: { $lt: nowISO }
    }).populate('userId', 'firstName fatherName phone walletBalance walletHold')
      .populate('serviceId', 'name providerName subCity woreda');

    for (const appointment of waitingAppointments) {
        const appointmentTime = new Date(appointment.appointmentDate);

        // TIER 3: Old appointment cleanup (from yesterday or earlier)
        if (appointment.appointmentDate < yesterdayStart) {
            await refundAppointment(appointment, 'MISSED_EXPIRED', 'Appointment expired - auto cleanup');
            stats.oldCleanups++;
            stats.totalRefunded += appointment.heldAmount || 0;
            continue;
        }

        // TIER 2: Hard timeout (3 hours past appointment)
        if (appointment.appointmentDate < threeHoursAgo) {
            await refundAppointment(appointment, 'MISSED_TIMEOUT', 'Service not confirmed after 3 hours');
            stats.hardTimeouts++;
            stats.totalRefunded += appointment.heldAmount || 0;
            continue;
        }

        // TIER 1: Soft reminder (30 minutes past appointment)
        if (appointment.appointmentDate < thirtyMinutesAgo) {
            // Check if reminder already sent (to avoid spamming)
            if (!appointment.cancellationReason?.includes('REMINDER_SENT')) {
                await sendStaffReminder(appointment);
                // Mark that reminder was sent
                appointment.cancellationReason = 'REMINDER_SENT';
                await appointment.save();
                stats.softReminders++;
            }
        }
    }

    console.log('[Appointment Timeout Service] Stats:', stats);
    return stats;
};

/**
 * Refund held money and update appointment status
 */
const refundAppointment = async (appointment: any, status: string, reason: string) => {
    const heldAmount = appointment.heldAmount || 0;

    if (heldAmount > 0 && appointment.paymentStatus === 'HELD') {
        // Release money back to wallet
        await User.findByIdAndUpdate(appointment.userId._id, {
            $inc: { walletBalance: heldAmount, walletHold: -heldAmount }
        });

        // Create wallet transaction
        await WalletTransaction.create({
            userId: appointment.userId._id,
            appointmentId: appointment._id,
            type: 'RELEASE',
            reason: 'TIMEOUT_REFUND',
            amount: heldAmount,
            description: reason
        });

        // Update appointment
        appointment.status = status;
        appointment.paymentStatus = 'RELEASED';
        appointment.cancellationReason = reason;
        appointment.cancelledByRole = 'SYSTEM';
        appointment.cancelledAt = new Date();
        await appointment.save();

        // Send notification to customer
        sendToUser(String(appointment.userId._id), 'appointment-timeout-refund', {
            appointmentId: appointment._id,
            serviceName: (appointment.serviceId as any)?.name,
            providerName: appointment.providerName,
            date: appointment.appointmentDate,
            amount: heldAmount,
            reason
        });

        // Log audit
        await logAudit({
            userId: appointment.userId._id,
            userRole: 'SYSTEM',
            action: 'APPOINTMENT_CANCEL',
            resource: 'Appointment',
            resourceId: appointment._id,
            details: {
                reason,
                refundAmount: heldAmount,
                serviceName: (appointment.serviceId as any)?.name,
                appointmentDate: appointment.appointmentDate
            },
            status: 'SUCCESS'
        });

        console.log(`[Timeout Refund] Appointment ${appointment._id}: ${heldAmount} refunded to user ${appointment.userId._id}`);
    }
};

/**
 * Send reminder to staff that appointment is expiring
 */
const sendStaffReminder = async (appointment: any) => {
    console.log(`[Soft Reminder] Appointment ${appointment._id} expiring soon (30+ min past)`);

    // Get service to find staff/provider
    const service = appointment.serviceId;
    if (service?.providerUserId) {
        sendToUser(String(service.providerUserId), 'appointment-expiring-reminder', {
            appointmentId: appointment._id,
            queueNumber: appointment.queueNumber,
            customerName: `${appointment.userId?.firstName} ${appointment.userId?.fatherName}`,
            serviceName: service.name,
            appointmentDate: appointment.appointmentDate,
            expiresIn: '2.5 hours'
        });
    }
};

/**
 * Handle staff override when service was delivered offline but timed out
 */
export const handleOfflineServiceOverride = async (appointmentId: string, staffUserId: string) => {
    const appointment = await Appointment.findById(appointmentId)
        .populate('userId', 'firstName fatherName phone walletBalance')
        .populate('serviceId', 'name');

    if (!appointment) {
        throw new Error('Appointment not found');
    }

    // Check if this appointment was auto-refunded
    if (appointment.paymentStatus === 'RELEASED' &&
        (appointment.status === 'MISSED_TIMEOUT' || appointment.status === 'MISSED_EXPIRED')) {

        const heldAmount = appointment.heldAmount || 0;

        // Mark as completed
        appointment.status = 'COMPLETED';
        appointment.paymentStatus = 'CHARGED';
        await appointment.save();

        // Create a debt/invoice for the customer
        // They received service but money was refunded
        await WalletTransaction.create({
            userId: appointment.userId._id,
            appointmentId: appointment._id,
            type: 'CHARGE',
            reason: 'OFFLINE_SERVICE_DEBT',
            amount: -heldAmount, // Negative = customer owes
            description: 'Service delivered offline - payment required'
        });

        // Notify customer they owe money
        sendToUser(String(appointment.userId._id), 'offline-service-payment-required', {
            appointmentId: appointment._id,
            serviceName: (appointment.serviceId as any)?.name,
            date: appointment.appointmentDate,
            amount: heldAmount,
            message: 'You received service. Payment was initially refunded due to system delay. Amount will be collected from your next wallet transaction.'
        });

        // Log audit
        await logAudit({
            userId: staffUserId,
            userRole: 'STAFF',
            action: 'APPOINTMENT_COMPLETE',
            resource: 'Appointment',
            resourceId: appointment._id,
            details: {
                override: true,
                reason: 'Service delivered offline',
                amount: heldAmount,
                previousStatus: 'MISSED_TIMEOUT'
            },
            status: 'SUCCESS'
        });

        console.log(`[Offline Override] Appointment ${appointment._id}: Service confirmed, customer owes ${heldAmount}`);
        return appointment;
    }

    throw new Error('Appointment was not auto-refunded or invalid status');
};
