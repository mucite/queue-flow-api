import mongoose from 'mongoose';
import Appointment from '../models/Appointment.js';
import User from '../models/User.js';
import WalletTransaction from '../models/WalletTransaction.js';
import { NO_SHOW_FEE, PLATFORM_NO_SHOW_SHARE } from '../config/env.js';
import { sendToUser } from '../utils/eventBus.js';
import { sendQueueUpdate } from '../utils/publicQueueBus.js';
import { sendTelegramMessage } from './telegram.service.js';

/**
 * QueueService - Centralized queue management with proper design patterns
 *
 * Design Patterns Used:
 * - Service Pattern: Encapsulates business logic
 * - Strategy Pattern: Different behaviors for status transitions
 * - Template Method: Common flow with customizable steps
 * - Repository Pattern: Data access abstraction
 */
export class QueueService {
    // Disable transactions by default (requires MongoDB replica set)
    // Set ENABLE_TRANSACTIONS=true in production if using replica sets
    private useTransactions: boolean = process.env.ENABLE_TRANSACTIONS === 'true';

    constructor() {
        if (this.useTransactions) {
            console.log('[QueueService] Transactions ENABLED');
        } else {
            console.log('[QueueService] Transactions DISABLED (using atomic operations instead)');
        }
    }

    /**
     * Safely start a session and transaction
     * Returns session if transactions are enabled, null otherwise
     */
    private async startSessionWithTransaction(): Promise<mongoose.ClientSession | null> {
        if (!this.useTransactions) {
            return null;
        }

        try {
            const session = await mongoose.startSession();
            await session.startTransaction();
            return session;
        } catch (error: any) {
            console.error('[QueueService] Transaction failed:', error.message);
            console.warn('[QueueService] Disabling transactions for this instance');
            this.useTransactions = false;
            return null;
        }
    }

    /**
     * Transition appointment to SERVING state
     * Validates preconditions and applies business rules
     * Uses atomic update to prevent race conditions
     */
    async serveAppointment(
        appointmentId: string,
        staffUserId: string,
        deskNumber?: number
    ): Promise<any> {
        // First check timing without transaction to fail fast
        const appt = await Appointment.findById(appointmentId);
        if (!appt) {
            throw new Error('Appointment not found');
        }

        const appointmentTime = new Date(appt.appointmentDate).getTime();
        if (Number.isFinite(appointmentTime) && Date.now() < appointmentTime) {
            throw new Error('Cannot serve before scheduled time');
        }

        // Use atomic findOneAndUpdate with status condition to prevent race conditions
        // This ensures only ONE staff can successfully transition from WAITING to SERVING
        const updateData: any = {
            status: 'SERVING'
        };
        if (deskNumber) {
            updateData.assignedDeskNumber = deskNumber;
        }

        const appointment = await Appointment.findOneAndUpdate(
            {
                _id: appointmentId,
                status: 'WAITING'  // Only update if status is WAITING
            },
            updateData,
            {
                returnDocument: 'after',  // Return the updated document
                runValidators: true
            }
        );

        if (!appointment) {
            // If null, it means the appointment was not found OR status was not WAITING
            const existing = await Appointment.findById(appointmentId);
            if (!existing) {
                throw new Error('Appointment not found');
            }
            throw new Error(`Cannot serve appointment with status: ${existing.status}. It may have been served by another staff member.`);
        }

        // Publish event for real-time updates
        sendQueueUpdate(String(appointment.serviceId));

        // Notify user via Telegram that it's their turn
        try {
            const user = await User.findById(appointment.userId).select('telegramChatId').lean();
            if ((user as any)?.telegramChatId) {
                const pad = (n: number) => String(n).padStart(3, '0');
                const tgText = `🔔 <b>It's Your Turn!</b>\n\n🎫 Queue #<b>${pad(appointment.queueNumber)}</b>\nPlease come to the service desk now. 🇪🇹`;
                await sendTelegramMessage((user as any).telegramChatId, tgText, 'HTML');
            }
        } catch (tgErr: any) {
            console.error('[Queue TG] Serve notification error:', tgErr.message);
        }

        return appointment;
    }

    /**
     * Complete appointment - final state
     * No refunds or penalties since booking fee already charged
     * Uses atomic update to prevent race conditions
     */
    async completeAppointment(appointmentId: string): Promise<any> {
        // Use atomic update with status condition
        const appointment = await Appointment.findOneAndUpdate(
            {
                _id: appointmentId,
                status: { $in: ['SERVING', 'WAITING'] }  // Can complete from SERVING or WAITING
            },
            { status: 'COMPLETED' },
            {
                returnDocument: 'after',
                runValidators: true
            }
        );

        if (!appointment) {
            const existing = await Appointment.findById(appointmentId);
            if (!existing) {
                throw new Error('Appointment not found');
            }
            throw new Error(`Cannot complete appointment with status: ${existing.status}`);
        }

        sendQueueUpdate(String(appointment.serviceId));

        return appointment;
    }

    /**
     * Mark appointment as missed - adds no-show debt
     * Uses atomic update and transaction to prevent race conditions
     */
    async missAppointment(appointmentId: string): Promise<any> {
        // First, get appointment to validate timing
        const appt = await Appointment.findById(appointmentId).populate('userId');
        if (!appt) {
            throw new Error('Appointment not found');
        }

        // Validate timing - cannot mark as missed before appointment time
        const appointmentTime = new Date(appt.appointmentDate).getTime();
        if (Number.isFinite(appointmentTime) && Date.now() < appointmentTime) {
            throw new Error('Cannot mark as missed before appointment time');
        }

        const session = await this.startSessionWithTransaction();

        try {
            // Use atomic update to claim the appointment (prevents race condition)
            // This ensures only ONE staff can successfully mark it as missed
            const platformShare = Math.round(NO_SHOW_FEE * PLATFORM_NO_SHOW_SHARE);
            const providerShare = NO_SHOW_FEE - platformShare;

            const appointment = session
                ? await Appointment.findOneAndUpdate(
                    {
                        _id: appointmentId,
                        status: { $in: ['WAITING', 'SERVING'] }
                    },
                    {
                        status: 'MISSED',
                        penaltyType: 'NO_SHOW',
                        platformShare,
                        providerShare
                    },
                    {
                        returnDocument: 'after',
                        runValidators: true,
                        session
                    }
                ).populate('userId')
                : await Appointment.findOneAndUpdate(
                    {
                        _id: appointmentId,
                        status: { $in: ['WAITING', 'SERVING'] }
                    },
                    {
                        status: 'MISSED',
                        penaltyType: 'NO_SHOW',
                        platformShare,
                        providerShare
                    },
                    {
                        returnDocument: 'after',
                        runValidators: true
                    }
                ).populate('userId');

            if (!appointment) {
                const existing = await Appointment.findById(appointmentId);
                if (!existing) {
                    throw new Error('Appointment not found');
                }
                throw new Error(`Cannot mark as missed with status: ${existing.status}. It may have been updated by another staff member.`);
            }

            // Add no-show debt atomically
            if (session) {
                await User.findByIdAndUpdate(
                    appointment.userId,
                    { $inc: { walletDebt: NO_SHOW_FEE } },
                    { session }
                );

                // Record debt transaction
                await WalletTransaction.create([{
                    userId: appointment.userId,
                    appointmentId: appointment._id,
                    type: 'DEBT',
                    reason: 'NO_SHOW_PENALTY',
                    amount: NO_SHOW_FEE,
                    debtAmount: NO_SHOW_FEE
                }], { session });

                await session.commitTransaction();
            } else {
                // Without transaction, use atomic operations
                await User.findByIdAndUpdate(
                    appointment.userId,
                    { $inc: { walletDebt: NO_SHOW_FEE } }
                );

                await WalletTransaction.create({
                    userId: appointment.userId,
                    appointmentId: appointment._id,
                    type: 'DEBT',
                    reason: 'NO_SHOW_PENALTY',
                    amount: NO_SHOW_FEE,
                    debtAmount: NO_SHOW_FEE
                });
            }

            // Notify user and update queue
            sendToUser(String(appointment.userId), 'debt-added', {
                appointmentId: appointment._id,
                amount: NO_SHOW_FEE,
                reason: 'No-show penalty'
            });
            sendQueueUpdate(String(appointment.serviceId));

            return appointment;
        } catch (error) {
            if (session) {
                await session.abortTransaction();
            }
            throw error;
        } finally {
            if (session) {
                session.endSession();
            }
        }
    }

    /**
     * Requeue appointment - move from SERVING back to WAITING
     * Used when customer needs more time or there's an issue
     * Uses atomic update to prevent race conditions
     */
    async requeueAppointment(appointmentId: string): Promise<any> {
        // Use atomic update with status condition
        const appointment = await Appointment.findOneAndUpdate(
            {
                _id: appointmentId,
                status: { $in: ['WAITING', 'SERVING'] }
            },
            {
                status: 'WAITING',
                $unset: { assignedDeskNumber: 1 }  // Remove desk assignment
            },
            {
                returnDocument: 'after',
                runValidators: true
            }
        );

        if (!appointment) {
            const existing = await Appointment.findById(appointmentId);
            if (!existing) {
                throw new Error('Appointment not found');
            }
            throw new Error('Appointment cannot be requeued from this status');
        }

        sendQueueUpdate(String(appointment.serviceId));

        return appointment;
    }

    async _legacyCleanup(): Promise<void> {
        const session = await this.startSessionWithTransaction();
        try {
            if (session) {
                session.endSession();
            }
        } catch (error) {
            console.error('[QueueService] Legacy cleanup failed:', error);
        }
    }

    /**
     * Validate if staff can access this appointment
     * Checks service assignment (location is already part of service definition)
     */
    async validateStaffAccess(
        staffUserId: string,
        appointmentId: string
    ): Promise<boolean> {
        const [staff, appointment] = await Promise.all([
            User.findById(staffUserId).select('assignedServiceId assignedServiceIds'),
            Appointment.findById(appointmentId).select('serviceId')
        ]);

        if (!staff || !appointment) return false;

        // Check service assignment - service already has location info
        const serviceIds = Array.isArray(staff.assignedServiceIds) && staff.assignedServiceIds.length > 0
            ? staff.assignedServiceIds.map(id => String(id))
            : (staff.assignedServiceId ? [String(staff.assignedServiceId)] : []);

        return serviceIds.includes(String(appointment.serviceId));
    }
}

// Export singleton instance
export const queueService = new QueueService();
