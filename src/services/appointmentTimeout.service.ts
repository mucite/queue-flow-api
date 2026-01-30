import Appointment from '../models/Appointment.js';
import User from '../models/User.js';
import WalletTransaction from '../models/WalletTransaction.js';
import { sendToUser } from '../utils/eventBus.js';
import { logAudit } from '../utils/audit.js';
import { NO_SHOW_FEE, PLATFORM_NO_SHOW_SHARE, PROVIDER_NO_SHOW_SHARE } from '../config/env.js';

interface TimeoutStats {
    missedCount: number;
    softReminders?: number;
    hardTimeouts?: number;
    oldCleanups?: number;
    totalRefunded?: number;
}

/**
 * Process appointment timeouts - mark as missed and add no-show debt
 *
 * After 3 hours past appointment time, appointments are marked as MISSED
 * and a no-show debt is added to the customer's account.
 */
export const processAppointmentTimeouts = async (): Promise<TimeoutStats> => {
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();

    const expiredAppointments = await Appointment.find({
        status: 'WAITING',
        appointmentDate: { $lt: threeHoursAgo }
    });

    let missedCount = 0;

    for (const appointment of expiredAppointments) {
        try {
            // Mark as missed
            appointment.status = 'MISSED_TIMEOUT';
            appointment.cancelledByRole = 'SYSTEM';
            appointment.cancelledAt = new Date();
            await appointment.save();

            // Add no-show debt
            await User.findByIdAndUpdate(appointment.userId, {
                $inc: { walletDebt: NO_SHOW_FEE }
            });

            await WalletTransaction.create({
                userId: appointment.userId,
                appointmentId: appointment._id,
                type: 'DEBT',
                reason: 'NO_SHOW_TIMEOUT',
                amount: NO_SHOW_FEE,
                debtAmount: NO_SHOW_FEE
            });

            // Calculate shares for provider payout
            const platformShare = Math.max(0, Math.min(NO_SHOW_FEE, PLATFORM_NO_SHOW_SHARE));
            const remaining = Math.max(0, NO_SHOW_FEE - platformShare);
            const providerBase = Math.max(0, Math.min(remaining, PROVIDER_NO_SHOW_SHARE));
            const providerShare = providerBase + Math.max(0, remaining - providerBase);

            appointment.penaltyType = 'NO_SHOW';
            appointment.platformShare = platformShare;
            appointment.providerShare = providerShare;
            await appointment.save();

            sendToUser(String(appointment.userId), 'appointment-missed-debt-added', {
                appointmentId: appointment._id,
                debtAmount: NO_SHOW_FEE,
                reason: 'No-show - appointment timed out after 3 hours'
            });

            await logAudit({
                userId: appointment.userId,
                userRole: 'SYSTEM',
                action: 'APPOINTMENT_MISS',
                resource: 'Appointment',
                resourceId: appointment._id,
                details: {
                    reason: 'Timeout after 3 hours',
                    debtAdded: NO_SHOW_FEE
                },
                status: 'SUCCESS'
            });

            missedCount++;
        } catch (error) {
            console.error(`[Timeout Error] Failed to process appointment ${appointment._id}:`, error);
        }
    }

    console.log(`[Appointment Timeout Service] Processed ${missedCount} timed-out appointments`);
    return {
        missedCount,
        softReminders: 0, // Deprecated: no longer used in new debt-based flow
        hardTimeouts: missedCount, // Same as missedCount in new flow
        oldCleanups: 0, // Deprecated: no longer used
        totalRefunded: 0 // Deprecated: no refunds in new debt-based flow
    };
};

// @deprecated - No longer needed in new debt-based flow
// Kept for reference during migration
