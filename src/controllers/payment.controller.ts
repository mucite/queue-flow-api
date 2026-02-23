import { Request, Response } from 'express';
import Payment from '../models/Payment.js';
import SubscriptionPayment from '../models/SubscriptionPayment.js';
import ProviderSubscription from '../models/ProviderSubscription.js';
import User from '../models/User.js';
import Service from '../models/Service.js';
import Appointment from '../models/Appointment.js';
import WalletTransaction from '../models/WalletTransaction.js';
import { initializePayment, verifyPayment, generateTxRef, sanitizeChapaDescription } from '../services/chapa.service.js';
import { DEFAULT_BOOKING_FEE } from '../config/env.js';
import { sendToUser } from '../utils/eventBus.js';
import { sendQueueUpdate } from '../utils/publicQueueBus.js';
import { logAudit, getClientIp } from '../utils/audit.js';
import { invalidateProviderStatus } from '../utils/providerStatusCache.js';
import { invalidateProviderCaches } from '../utils/providerQueries.js';
import { cacheService } from '../services/cache.service.js';
import { sendBookingConfirmation } from '../services/sms.service.js';
import { formatEthiopianDateForSMS } from '../utils/ethiopianDate.js';

interface AuthRequest extends Request {
    user?: any;
}

/**
 * Initialize payment for booking
 */
export const initializeBookingPayment = async (req: AuthRequest, res: Response) => {
    try {
        const { serviceId, appointmentDate, providerName, subCity, woreda, slotInterval, estimatedTravelMinutes } = req.body;

        // Validate service
        const service = await Service.findById(serviceId);
        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }
        if (service.deletedAt) {
            return res.status(400).json({ message: 'Service is no longer available' });
        }
        if (service.status !== 'ACTIVE') {
            return res.status(400).json({ message: 'Service is not active' });
        }

        // Check if user already has an upcoming appointment for this service
        const nowIso = new Date().toISOString();
        const existingUserBooking = await Appointment.findOne({
            userId: req.user.id,
            serviceId,
            appointmentDate: { $gte: nowIso },
            status: { $in: ['WAITING', 'SERVING'] }
        });
        if (existingUserBooking) {
            return res.status(400).json({
                message: 'You already have an upcoming appointment for this service. Please cancel it first.'
            });
        }

        // Get user with debt information
        const user = await User.findById(req.user.id).select('firstName fatherName email phone walletDebt');
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        // Calculate total amount
        const bookingFee = service.bookingFee || DEFAULT_BOOKING_FEE;
        const debtAmount = user.walletDebt || 0;
        const totalAmount = debtAmount + bookingFee;

        // Generate unique transaction reference
        const txRef = generateTxRef();

        // Set reservation expiry (5 minutes from now)
        const reservationExpiry = new Date(Date.now() + 5 * 60 * 1000);

        // Calculate capacity limits
        const capacity = service.deskCount || 1;
        const datePart = appointmentDate.split('T')[0];
        const dayStart = `${datePart}T00:00:00.000Z`;
        const dayEnd = `${datePart}T23:59:59.999Z`;
        const requestedSlotInterval = slotInterval || service.slotInterval || 30;
        const startTime = service.startTime || '08:00';
        const endTime = service.endTime || '17:00';
        const startMinutes = parseInt(startTime.split(':')[0]) * 60 + parseInt(startTime.split(':')[1]);
        const endMinutes = parseInt(endTime.split(':')[0]) * 60 + parseInt(endTime.split(':')[1]);
        const totalPossibleSlots = Math.floor((endMinutes - startMinutes) / requestedSlotInterval) + 1;
        const maxDayCapacity = totalPossibleSlots * capacity;

        // Check capacity with Redis cache (fallback to MongoDB for accuracy)
        const now = new Date();
        const dateString = appointmentDate.split('T')[0]; // YYYY-MM-DD format

        // Try cache first
        let totalOccupied = await cacheService.getCapacity(serviceId, dateString);

        if (totalOccupied === null) {
            // Cache miss - query MongoDB (source of truth)
            const [existingBookings, activeReservations] = await Promise.all([
                Appointment.countDocuments({
                    serviceId,
                    appointmentDate: { $gte: dayStart, $lt: dayEnd },
                    status: { $in: ['WAITING', 'SERVING'] }
                }),
                Payment.countDocuments({
                    'appointmentData.serviceId': serviceId,
                    'appointmentData.appointmentDate': { $gte: dayStart, $lt: dayEnd },
                    status: 'PENDING',
                    reservedUntil: { $gt: now }
                })
            ]);

            totalOccupied = existingBookings + activeReservations;

            // Cache the result for next requests (short TTL)
            await cacheService.setCapacity(serviceId, dateString, totalOccupied);
        }

        if (totalOccupied >= maxDayCapacity) {
            return res.status(400).json({
                message: 'This day is fully booked or has pending reservations. Please select another date or try again later.'
            });
        }

        const [slotBookings, slotReservations] = await Promise.all([
            Appointment.countDocuments({
                serviceId,
                appointmentDate,
                status: { $in: ['WAITING', 'SERVING'] }
            }),
            Payment.countDocuments({
                'appointmentData.serviceId': serviceId,
                'appointmentData.appointmentDate': appointmentDate,
                status: 'PENDING',
                reservedUntil: { $gt: now }
            })
        ]);

        const slotOccupied = slotBookings + slotReservations;

        if (slotOccupied >= capacity) {
            return res.status(400).json({
                message: 'This time slot is already booked. Please select another time.'
            });
        }

        // Create payment record with reservation
        const createdPayment = await Payment.create({
            userId: req.user.id,
            appointmentData: {
                serviceId,
                appointmentDate,
                providerName,
                subCity,
                woreda,
                slotInterval,
                estimatedTravelMinutes: estimatedTravelMinutes || 15 // Default: 15 minutes
            },
            totalAmount,
            debtAmount,
            bookingFee,
            chapaReference: txRef,
            status: 'PENDING',
            reservedUntil: reservationExpiry
        });

        // Initialize Chapa payment
        const chapaResponse = await initializePayment({
                amount: totalAmount,
                email: user.email || `${user.phone}@placeholder.com`,
                txRef,
                firstName: user.firstName,
                lastName: user.fatherName,
                phone: user.phone,
                customization: {
                    title: 'Queue Booking', // Max 16 chars for Chapa
                    description: sanitizeChapaDescription(
                        debtAmount > 0
                            ? `Booking fee ${bookingFee}br plus debt ${debtAmount}br`
                            : `Booking fee for ${service.name}`
                    )
                }
        });

        // Update payment with checkout URL
        createdPayment.chapaCheckoutUrl = chapaResponse.data.checkout_url;
        await createdPayment.save();

        // Invalidate capacity and availability caches immediately
        await Promise.all([
            cacheService.resetCapacity(serviceId, dateString),
            cacheService.invalidateAvailability(serviceId, dateString)
        ]);

        await logAudit({
                userId: req.user.id,
                userRole: req.user.role,
                action: 'PAYMENT_INITIALIZE',
                resource: 'Payment',
                resourceId: createdPayment._id,
                details: {
                    totalAmount,
                    debtAmount,
                    bookingFee,
                    serviceId
                },
                ip: getClientIp(req),
                userAgent: req.headers['user-agent']
        });

        res.json({
                paymentId: createdPayment._id,
                totalAmount,
                debtAmount,
                bookingFee,
                chapaCheckoutUrl: chapaResponse.data.checkout_url,
                txRef,
                message: debtAmount > 0
                    ? `You have ${debtAmount}br outstanding debt. Total payment: ${totalAmount}br`
                    : `Booking fee: ${bookingFee}br`
        });
    } catch (error: any) {
        console.error('Payment initialization error:', error);

        // Extract error message properly
        let errorMessage = 'Failed to initialize payment';
        if (error instanceof Error) {
            errorMessage = error.message;
        } else if (error?.response?.data?.message) {
            errorMessage = error.response.data.message;
        } else if (typeof error === 'string') {
            errorMessage = error;
        } else if (error?.message) {
            errorMessage = error.message;
        }

        res.status(500).json({
            message: errorMessage,
            error: process.env.NODE_ENV === 'development' ? error?.stack || String(error) : undefined
        });
    }
};

/**
 * Chapa webhook handler for payment verification (booking & subscription)
 */
export const chapaWebhook = async (req: Request, res: Response) => {
    try {
        // Chapa sends 'trx_ref' (with extra 'r'), not 'tx_ref'
        const { trx_ref, tx_ref, status } = req.body;
        const txRef = trx_ref || tx_ref; // Support both field names

        console.log('Webhook received:', { txRef, status, body: req.body });

        if (!txRef) {
            return res.status(400).json({ message: 'Transaction reference missing' });
        }

        // Check if it's a booking payment
        const bookingPayment = await Payment.findOne({ chapaReference: txRef });
        if (bookingPayment) {
            // Skip if already processed
            if (bookingPayment.status === 'COMPLETED') {
                return res.json({ message: 'Payment already processed' });
            }

            // Verify payment with Chapa API
            const verification = await verifyPayment(txRef);

            if (verification.data.status === 'success' && status === 'success') {
                // Store Chapa's actual reference for refunds
                bookingPayment.chapaReference = verification.data.reference;
                await bookingPayment.save();

                await processSuccessfulPayment(bookingPayment);
                return res.json({ message: 'Booking payment processed successfully' });
            } else {
                // Payment failed - release reservation
                bookingPayment.status = 'FAILED';
                bookingPayment.reservedUntil = undefined;
                await bookingPayment.save();
                return res.json({ message: 'Payment verification failed' });
            }
        }

        // Check if it's a subscription payment
        const subscriptionPayment = await SubscriptionPayment.findOne({ chapaReference: txRef });
        if (subscriptionPayment) {
            // Skip if already processed
            if (subscriptionPayment.status === 'COMPLETED') {
                return res.json({ message: 'Payment already processed' });
            }

            // Verify payment with Chapa API
            const verification = await verifyPayment(txRef);

            if (verification.data.status === 'success' && status === 'success') {
                // Store Chapa's actual reference for refunds
                subscriptionPayment.chapaReference = verification.data.reference;
                await subscriptionPayment.save();

                await processSuccessfulSubscriptionPayment(subscriptionPayment, verification);
                return res.json({ message: 'Subscription payment processed successfully' });
            } else {
                subscriptionPayment.status = 'FAILED';
                subscriptionPayment.failedAt = new Date();
                await subscriptionPayment.save();
                return res.json({ message: 'Payment verification failed' });
            }
        }

        return res.status(404).json({ message: 'Payment not found' });
    } catch (error: any) {
        console.error('Webhook error:', error);
        res.status(500).json({ message: error.message || 'Webhook processing failed' });
    }
};

/**
 * Check payment status
 */
export const checkPaymentStatus = async (req: AuthRequest, res: Response) => {
    try {
        const { paymentId } = req.params;

        const payment = await Payment.findById(paymentId);
        if (!payment) {
            return res.status(404).json({ message: 'Payment not found' });
        }

        // Verify ownership
        if (payment.userId.toString() !== req.user.id) {
            return res.status(403).json({ message: 'Forbidden' });
        }

        // If pending, try to verify with Chapa (with timeout protection)
        if (payment.status === 'PENDING') {
            try {
                const verification = await verifyPayment(payment.chapaReference);
                if (verification.data.status === 'success') {
                    // Store Chapa's actual reference for refunds
                    payment.chapaReference = verification.data.reference;
                    await payment.save();

                    await processSuccessfulPayment(payment);
                    // Reload payment after successful processing
                    const updatedPayment = await Payment.findById(paymentId).populate('appointmentId');
                    if (updatedPayment) {
                        return res.json({
                            status: updatedPayment.status,
                            appointmentId: updatedPayment.appointmentId,
                            totalAmount: updatedPayment.totalAmount,
                            debtCleared: updatedPayment.debtAmount,
                            bookingFeePaid: updatedPayment.bookingFee,
                            completedAt: updatedPayment.completedAt,
                            refundedAt: updatedPayment.refundedAt,
                            refundReference: updatedPayment.refundReference
                        });
                    }
                }
            } catch (error: any) {
                console.error('Payment verification error:', error.message || error);
                // Continue to return current payment status even if verification fails
            }
        }

        // Return current payment status
        if (payment.appointmentId) {
            await payment.populate('appointmentId');
        }

        res.json({
            status: payment.status,
            appointmentId: payment.appointmentId,
            totalAmount: payment.totalAmount,
            debtCleared: payment.debtAmount,
            bookingFeePaid: payment.bookingFee,
            completedAt: payment.completedAt,
            refundedAt: payment.refundedAt,
            refundReference: payment.refundReference
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message });
    }
};

/**
 * Process successful payment and create appointment
 */
async function processSuccessfulPayment(payment: any) {
    try {
        // Clear user debt if any
        if (payment.debtAmount > 0) {
            await User.findByIdAndUpdate(
                payment.userId,
                { $set: { walletDebt: 0 } }
            );

            // Create debt clearance transaction
            await WalletTransaction.create([{
                userId: payment.userId,
                type: 'PAYMENT',
                reason: 'DEBT_CLEARANCE',
                amount: payment.debtAmount,
                debtAmount: -payment.debtAmount,
                chapaReference: payment.chapaReference
            }]);
        }

        // Create booking fee transaction
        await WalletTransaction.create([{
            userId: payment.userId,
            type: 'PAYMENT',
            reason: 'BOOKING_FEE',
            amount: payment.bookingFee,
            chapaReference: payment.chapaReference
        }]);

        // Get queue number
        const { serviceId, appointmentDate } = payment.appointmentData;
        const datePart = appointmentDate.split('T')[0];
        const dayStart = `${datePart}T00:00:00.000Z`;
        const dayEnd = `${datePart}T23:59:59.999Z`;
        const dayCount = await Appointment.countDocuments({
            appointmentDate: { $gte: dayStart, $lt: dayEnd },
            serviceId,
            status: { $in: ['WAITING', 'SERVING', 'SCHEDULED'] }
        });

        // Create appointment
        const appointment = await Appointment.create([{
            userId: payment.userId,
            serviceId: payment.appointmentData.serviceId,
            appointmentDate: payment.appointmentData.appointmentDate,
            queueNumber: dayCount + 1,
            providerName: payment.appointmentData.providerName,
            subCity: payment.appointmentData.subCity,
            woreda: payment.appointmentData.woreda,
            slotInterval: payment.appointmentData.slotInterval,
            bookingFee: payment.bookingFee,
            bookingFeeStatus: 'PAID',
            paymentId: payment._id,
            estimatedTravelMinutes: payment.appointmentData.estimatedTravelMinutes || 15,
            status: 'SCHEDULED',
            paymentMethod: 'CHAPA'
        }]);

        // Update payment record and release reservation
        payment.status = 'COMPLETED';
        payment.appointmentId = appointment[0]._id;
        payment.completedAt = new Date();
        payment.reservedUntil = undefined;  // Release reservation
        await payment.save();

        // Invalidate capacity and availability caches immediately
        await Promise.all([
            cacheService.resetCapacity(serviceId, datePart),
            cacheService.invalidateAvailability(serviceId, datePart)
        ]);

        // Invalidate provider caches + send booking confirmation SMS
        const service = await Service.findById(serviceId).select('providerUserId name');
        try {
            if (service) {
                await invalidateProviderCaches(String(service.providerUserId));
            }

            const user = await User.findById(payment.userId).select('phone').lean();
            if (user && user.phone && service) {
                const ethiopianDate = formatEthiopianDateForSMS(appointment[0].appointmentDate);
                const smsSent = await sendBookingConfirmation(
                    user.phone,
                    service.name,
                    ethiopianDate,
                    appointment[0].queueNumber
                );

                if (smsSent) {
                    console.log(`[Booking SMS] ✓ Confirmation sent to ${user.phone} - Queue #${appointment[0].queueNumber}`);
                } else {
                    console.warn(`[Booking SMS] ✗ Failed to send confirmation to ${user.phone}`);
                }
            } else {
                console.warn(`[Booking SMS] Skipped — user: ${!!user}, phone: ${!!(user as any)?.phone}, service: ${!!service}`);
            }
        } catch (smsError: any) {
            // Don't fail the booking if SMS fails
            console.error('[Booking SMS] Error sending confirmation:', smsError.message);
        }

        // Send notifications
        sendToUser(String(payment.userId), 'payment-success', {
            appointmentId: appointment[0]._id,
            queueNumber: appointment[0].queueNumber,
            totalPaid: payment.totalAmount,
            debtCleared: payment.debtAmount
        });

        sendQueueUpdate(String(serviceId));

        await logAudit({
            userId: payment.userId,
            userRole: 'CUSTOMER',
            action: 'PAYMENT_COMPLETE',
            resource: 'Payment',
            resourceId: payment._id,
            details: {
                appointmentId: appointment[0]._id,
                totalAmount: payment.totalAmount,
                debtCleared: payment.debtAmount
            },
            status: 'SUCCESS'
        });

        console.log(`Payment processed successfully: ${payment.chapaReference}`);
    } catch (error) {
        throw error;
    }
}

/**
 * Process successful subscription payment
 */
async function processSuccessfulSubscriptionPayment(payment: any, chapaResponse: any) {
    // Update payment status
    payment.status = 'COMPLETED';
    payment.chapaResponse = chapaResponse;
    payment.completedAt = new Date();
    await payment.save();

    // Update subscription invoice
    const subscription = await ProviderSubscription.findById(payment.subscriptionId);
    if (subscription) {
        const now = new Date();
        subscription.status = 'ACTIVE';
        subscription.paymentId = payment._id;
        subscription.paidAt = now;

        // Set expiration to 30 days from now (not calendar month)
        const expiresAt = new Date(now);
        expiresAt.setDate(expiresAt.getDate() + 30);
        subscription.expiresAt = expiresAt;

        await subscription.save();

        // Invalidate provider status cache
        if (subscription.providerId) {
            invalidateProviderStatus(String(subscription.providerId));

            // Notify provider
            sendToUser(String(subscription.providerId), 'subscription-paid', {
                subscriptionId: subscription._id,
                period: subscription.period,
                amount: payment.amount
            });
        }

        await logAudit({
            userId: payment.userId,
            userRole: 'PROVIDER',
            action: 'SUBSCRIPTION_PAYMENT_COMPLETE',
            resource: 'SubscriptionPayment',
            resourceId: payment._id,
            details: {
                subscriptionId: subscription._id,
                period: subscription.period,
                amount: payment.amount
            },
            status: 'SUCCESS'
        });
    }

    console.log(`Subscription payment processed successfully: ${payment.chapaReference}`);
}

export default {
    initializeBookingPayment,
    chapaWebhook,
    checkPaymentStatus
};