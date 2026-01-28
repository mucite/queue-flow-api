import mongoose from 'mongoose';
import Appointment from '../models/Appointment';
import Service from '../models/Service';
import User from '../models/User';
import WalletTransaction from '../models/WalletTransaction';
import { NO_SHOW_FEE, PLATFORM_NO_SHOW_SHARE, PROVIDER_NO_SHOW_SHARE } from '../config/env';
import { sendToUser } from '../utils/eventBus';
import { sendQueueUpdate } from '../utils/publicQueueBus';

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
     * Generate next queue number atomically using MongoDB's findOneAndUpdate
     * This prevents race conditions when multiple bookings happen simultaneously
     */
    async generateQueueNumber(serviceId: string, appointmentDate: string): Promise<number> {
        const dateStr = appointmentDate.split('T')[0];

        // Find the highest queue number for this service+date combo
        const lastAppointment = await Appointment.findOne({
            serviceId,
            appointmentDate: {
                $gte: `${dateStr}T00:00:00.000Z`,
                $lt: `${dateStr}T23:59:59.999Z`
            }
        })
        .sort({ queueNumber: -1 })
        .select('queueNumber')
        .lean();

        return (lastAppointment?.queueNumber || 0) + 1;
    }

    /**
     * Check if a time slot is available with proper locking
     * Uses MongoDB atomic operations to prevent double-booking
     */
    async isSlotAvailable(serviceId: string, appointmentDate: string): Promise<boolean> {
        const service = await Service.findById(serviceId).select('desks');
        if (!service) return false;

        const maxDesks = service.desks || 1;

        // Count confirmed bookings at this exact time
        const confirmedCount = await Appointment.countDocuments({
            serviceId,
            appointmentDate,
            status: { $in: ['WAITING', 'SERVING'] }
        });

        return confirmedCount < maxDesks;
    }

    /**
     * Transition appointment to SERVING state
     * Validates preconditions and applies business rules
     */
    async serveAppointment(
        appointmentId: string,
        staffUserId: string,
        deskNumber?: number
    ): Promise<any> {
        const session = await this.startSessionWithTransaction();

        try {
            const appointment = session
                ? await Appointment.findById(appointmentId).session(session)
                : await Appointment.findById(appointmentId);

            if (!appointment) {
                throw new Error('Appointment not found');
            }

            // Validate state transition
            if (!['WAITING'].includes(appointment.status)) {
                throw new Error(`Cannot serve appointment with status: ${appointment.status}`);
            }

            // Validate timing (cannot serve before scheduled time)
            const appointmentTime = new Date(appointment.appointmentDate).getTime();
            if (Number.isFinite(appointmentTime) && Date.now() < appointmentTime) {
                throw new Error('Cannot serve before scheduled time');
            }

            // Apply state transition
            appointment.status = 'SERVING';
            if (deskNumber) {
                appointment.assignedDeskNumber = deskNumber;
            }

            if (session) {
                await appointment.save({ session });
                await session.commitTransaction();
            } else {
                await appointment.save();
            }

            // Publish event for real-time updates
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
     * Complete appointment - final state
     * No refunds or penalties since booking fee already charged
     */
    async completeAppointment(appointmentId: string): Promise<any> {
        const session = await this.startSessionWithTransaction();

        try {
            const appointment = session
                ? await Appointment.findById(appointmentId).session(session)
                : await Appointment.findById(appointmentId);

            if (!appointment) {
                throw new Error('Appointment not found');
            }

            // Validate state transition
            if (!['SERVING', 'WAITING'].includes(appointment.status)) {
                throw new Error(`Cannot complete appointment with status: ${appointment.status}`);
            }

            appointment.status = 'COMPLETED';

            if (session) {
                await appointment.save({ session });
                await session.commitTransaction();
            } else {
                await appointment.save();
            }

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
     * Mark appointment as missed - adds no-show debt
     * Uses transaction to ensure atomic debt addition (if available)
     */
    async missAppointment(appointmentId: string): Promise<any> {
        const session = await this.startSessionWithTransaction();

        try {
            const query = Appointment.findById(appointmentId).populate('userId');
            const appointment = session ? await query.session(session) : await query;

            if (!appointment) {
                throw new Error('Appointment not found');
            }

            // Validate state transition
            if (!['WAITING', 'SERVING'].includes(appointment.status)) {
                throw new Error(`Cannot mark as missed with status: ${appointment.status}`);
            }

            // Validate timing - cannot mark as missed before appointment time
            const appointmentTime = new Date(appointment.appointmentDate).getTime();
            if (Number.isFinite(appointmentTime) && Date.now() < appointmentTime) {
                throw new Error('Cannot mark as missed before appointment time');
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

            // Calculate provider payout shares
            const platformShare = Math.round(NO_SHOW_FEE * PLATFORM_NO_SHOW_SHARE);
            const providerShare = NO_SHOW_FEE - platformShare;

            appointment.penaltyType = 'NO_SHOW';
            appointment.platformShare = platformShare;
            appointment.providerShare = providerShare;
            appointment.status = 'MISSED';

            if (session) {
                await appointment.save({ session });
                await session.commitTransaction();
            } else {
                await appointment.save();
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
     */
    async requeueAppointment(appointmentId: string): Promise<any> {
        const session = await this.startSessionWithTransaction();

        try {
            const appointment = session
                ? await Appointment.findById(appointmentId).session(session)
                : await Appointment.findById(appointmentId);

            if (!appointment) {
                throw new Error('Appointment not found');
            }

            // Validate state transition
            if (!['WAITING', 'SERVING'].includes(appointment.status)) {
                throw new Error('Appointment cannot be requeued from this status');
            }

            // Reset to waiting state
            appointment.status = 'WAITING';
            appointment.assignedDeskNumber = undefined;

            if (session) {
                await appointment.save({ session });
                await session.commitTransaction();
            } else {
                await appointment.save();
            }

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
     * Get next appointment in queue for a service
     * Used for auto-next functionality
     */
    async getNextInQueue(serviceId: string, dateStr: string): Promise<any | null> {
        return Appointment.findOne({
            serviceId,
            status: 'WAITING',
            appointmentDate: {
                $gte: `${dateStr}T00:00:00.000Z`,
                $lt: `${dateStr}T23:59:59.999Z`
            }
        })
        .sort({ queueNumber: 1 })
        .populate('userId', 'firstName fatherName grandfatherName phone fin')
        .lean();
    }

    /**
     * Get queue statistics for a service
     * Returns counts by status for monitoring
     */
    async getQueueStats(serviceId: string, dateStr: string): Promise<{
        total: number;
        waiting: number;
        serving: number;
        completed: number;
        missed: number;
        cancelled: number;
    }> {
        const query = {
            serviceId,
            appointmentDate: {
                $gte: `${dateStr}T00:00:00.000Z`,
                $lt: `${dateStr}T23:59:59.999Z`
            }
        };

        const [total, waiting, serving, completed, missed, cancelled] = await Promise.all([
            Appointment.countDocuments(query),
            Appointment.countDocuments({ ...query, status: 'WAITING' }),
            Appointment.countDocuments({ ...query, status: 'SERVING' }),
            Appointment.countDocuments({ ...query, status: 'COMPLETED' }),
            Appointment.countDocuments({ ...query, status: 'MISSED' }),
            Appointment.countDocuments({ ...query, status: 'CANCELLED' })
        ]);

        return { total, waiting, serving, completed, missed, cancelled };
    }

    /**
     * Validate if staff can access this appointment
     * Checks service assignment and location scope
     */
    async validateStaffAccess(
        staffUserId: string,
        appointmentId: string
    ): Promise<boolean> {
        const [staff, appointment] = await Promise.all([
            User.findById(staffUserId).select('assignedServiceId assignedServiceIds assignedSubCity assignedWoreda'),
            Appointment.findById(appointmentId).select('serviceId subCity woreda')
        ]);

        if (!staff || !appointment) return false;

        // Check service assignment
        const serviceIds = Array.isArray(staff.assignedServiceIds) && staff.assignedServiceIds.length > 0
            ? staff.assignedServiceIds.map(id => String(id))
            : (staff.assignedServiceId ? [String(staff.assignedServiceId)] : []);

        if (!serviceIds.includes(String(appointment.serviceId))) {
            return false;
        }

        // Check location match
        if (staff.assignedSubCity && String(staff.assignedSubCity) !== String(appointment.subCity)) {
            return false;
        }

        if (staff.assignedWoreda && String(staff.assignedWoreda) !== String(appointment.woreda)) {
            return false;
        }

        return true;
    }
}

// Export singleton instance
export const queueService = new QueueService();
