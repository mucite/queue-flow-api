import { Request, Response } from 'express';
import crypto from 'crypto';
import Payment from '../models/Payment.js';
import User from '../models/User.js';
import Service from '../models/Service.js';
import Appointment from '../models/Appointment.js';
import AppointmentSlot from '../models/AppointmentSlot.js';
import WalletTransaction from '../models/WalletTransaction.js';
import { initializePayment, verifyPayment, generateTxRef, sanitizeChapaDescription } from '../services/chapa.service.js';
import { DEFAULT_BOOKING_FEE } from '../config/env.js';
import { sendToUser } from '../utils/eventBus.js';
import { sendQueueUpdate } from '../utils/publicQueueBus.js';
import { logAudit, getClientIp } from '../utils/audit.js';
import { invalidateProviderCaches } from '../utils/providerQueries.js';
import { cacheService } from '../services/cache.service.js';
import { sendBookingConfirmation } from '../services/sms.service.js';
import { formatEthiopianDateForSMS } from '../utils/ethiopianDate.js';
import { sendTelegramMessage } from '../services/telegram.service.js';
import { FinancialService } from '../services/financial.service.js';

interface AuthRequest extends Request {
    user?: any;
}

/**
 * Initialize payment for booking
 */
export const initializeBookingPayment = async (req: AuthRequest, res: Response) => {
    try {
        const { serviceId, appointmentDate, providerName, subCity, woreda, slotInterval, estimatedTravelMinutes, _telegramReturnUrl } = req.body;

        // Fetch service, check for duplicate booking, and get user info — all in parallel
        const [service, existingUserBooking, user] = await Promise.all([
            Service.findById(serviceId).lean(),
            Appointment.findOne({
                userId: req.user.id,
                serviceId,
                status: { $in: ['WAITING', 'SERVING', 'SCHEDULED'] }
            }).lean(),
            User.findById(req.user.id).select('firstName fatherName email phone walletDebt').lean()
        ]);

        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }
        if ((service as any).deletedAt) {
            return res.status(400).json({ message: 'Service is no longer available' });
        }
        if ((service as any).status !== 'ACTIVE') {
            return res.status(400).json({ message: 'Service is not active' });
        }
        if (existingUserBooking) {
            return res.status(400).json({
                message: 'You already have an active appointment for this service. Please wait for it to complete or cancel it before booking again.'
            });
        }
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        const datePart = appointmentDate.split('T')[0];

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
                    status: { $in: ['WAITING', 'SERVING', 'SCHEDULED'] }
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

        // Atomic slot reservation using optimistic increment.
        // findOneAndUpdate with upsert atomically increments bookedCount (creating the
        // document on first booking). We then check the returned value: if bookedCount
        // exceeds capacity we roll back the increment immediately. Because MongoDB
        // serialises document-level $inc operations, each concurrent caller gets a
        // unique post-increment value — the first `capacity` callers proceed, the rest
        // are rolled back. The rollback window is ~1-2ms and is safe.
        const slot = await AppointmentSlot.findOneAndUpdate(
            { serviceId, appointmentDate },
            {
                $inc: { bookedCount: 1 },
                $set: { capacity },                         // always sync with current service deskCount
                $setOnInsert: { lastQueueNumber: 0, createdAt: new Date() }
            },
            { upsert: true, returnDocument: 'after' }
        );

        if (slot.bookedCount > capacity) {
            // bookedCount may be stale (expired reservations not yet cleaned up, or PROCESSING gap).
            // Re-verify against actual live records before rejecting.
            const [activeAppts, activePayments] = await Promise.all([
                Appointment.countDocuments({
                    serviceId,
                    appointmentDate,
                    status: { $in: ['WAITING', 'SERVING', 'SCHEDULED'] }
                }),
                Payment.countDocuments({
                    'appointmentData.serviceId': serviceId,
                    'appointmentData.appointmentDate': appointmentDate,
                    $or: [
                        { status: 'PROCESSING' },
                        { status: 'PENDING', reservedUntil: { $gt: new Date() } }
                    ]
                })
            ]);
            const actual = activeAppts + activePayments;

            if (actual >= capacity) {
                // Truly full — roll back and reject
                await AppointmentSlot.findOneAndUpdate(
                    { serviceId, appointmentDate },
                    { $inc: { bookedCount: -1 } }
                );
                return res.status(400).json({
                    message: 'This time slot is already booked. Please select another time.'
                });
            }

            // bookedCount was stale — self-heal to actual + 1 (this booking) and proceed
            await AppointmentSlot.findOneAndUpdate(
                { serviceId, appointmentDate },
                { $set: { bookedCount: actual + 1 } }
            );
        }

        // Create a payment record with reservation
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

        // Initialize Chapa payment — roll back slot reservation on failure
        let chapaResponse;
        try {
            chapaResponse = await initializePayment({
                amount: totalAmount,
                email: user.email || `${user.phone}@placeholder.com`,
                txRef,
                firstName: user.firstName,
                lastName: user.fatherName,
                phone: user.phone,
                returnUrl: _telegramReturnUrl || undefined,
                customization: {
                    title: 'Queue Booking', // Max 16 chars for Chapa
                    description: sanitizeChapaDescription(
                        debtAmount > 0
                            ? `Booking fee ${bookingFee}br plus debt ${debtAmount}br`
                            : `Booking fee for ${service.name}`
                    )
                }
            });
        } catch (chapaError: any) {
            // Chapa failed — release the slot reservation immediately so other users
            // can book. The payment record will also be marked FAILED.
            await AppointmentSlot.findOneAndUpdate(
                { serviceId, appointmentDate },
                { $inc: { bookedCount: -1 } }
            );
            createdPayment.status = 'FAILED';
            await createdPayment.save();
            throw chapaError;
        }

        // Update payment with checkout URL
        createdPayment.chapaCheckoutUrl = chapaResponse.data.checkout_url;
        await createdPayment.save();

        // Respond immediately — cache invalidation and audit log are fire-and-forget
        res.json({
                paymentId: createdPayment._id,
                totalAmount,
                debtAmount,
                bookingFee,
                chapaCheckoutUrl: chapaResponse.data.checkout_url,
                reservedUntil: createdPayment.reservedUntil,
                txRef,
                message: debtAmount > 0
                    ? `You have ${debtAmount}br outstanding debt. Total payment: ${totalAmount}br`
                    : `Booking fee: ${bookingFee}br`
        });

        // Fire-and-forget: cache invalidation + audit (non-critical, ~10-30ms saved)
        void Promise.all([
            cacheService.resetCapacity(serviceId, dateString),
            cacheService.invalidateAvailability(serviceId, dateString),
            logAudit({
                userId: req.user.id,
                userRole: req.user.role,
                action: 'PAYMENT_INITIALIZE',
                resource: 'Payment',
                resourceId: createdPayment._id,
                details: { totalAmount, debtAmount, bookingFee, serviceId },
                ip: getClientIp(req),
                userAgent: req.headers['user-agent']
            })
        ]);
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
 * Chapa webhook handler for payment verification
 */
export const chapaWebhook = async (req: Request, res: Response) => {
    try {
        // --- Signature verification (HMAC-SHA256) ---
        // Chapa signs the raw request body with CHAPA_WEBHOOK_SECRET.
        // If the secret is configured, reject any request that doesn't match.
        const webhookSecret = process.env.CHAPA_WEBHOOK_SECRET;
        if (webhookSecret) {
            const signature = (req.headers['chapa-signature'] || req.headers['x-chapa-signature']) as string | undefined;
            const rawBody = (req as any).rawBody as Buffer | undefined;
            if (!signature || !rawBody) {
                return res.status(401).json({ message: 'Missing webhook signature' });
            }
            const expected = crypto
                .createHmac('sha256', webhookSecret)
                .update(rawBody)
                .digest('hex');
            if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
                console.warn('[Webhook] Signature mismatch — possible spoofed request');
                return res.status(401).json({ message: 'Invalid webhook signature' });
            }
        }

        // Chapa sends 'trx_ref' (with extra 'r'), not 'tx_ref'
        const { trx_ref, tx_ref, status } = req.body;
        const txRef = trx_ref || tx_ref; // Support both field names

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

        // If pending, try to verify with Chapa — throttled to once every 30 s
        // to avoid hammering Chapa on every 4-second frontend poll.
        // ?force=true bypasses the throttle for user-triggered checks (mount, visibility return).
        const forceCheck = req.query.force === 'true';
        const CHAPA_CHECK_COOLDOWN_MS = 30_000;
        const canCheckChapa = payment.status === 'PENDING' && (
            forceCheck ||
            !payment.lastChapaCheckAt ||
            Date.now() - payment.lastChapaCheckAt.getTime() > CHAPA_CHECK_COOLDOWN_MS
        );
        if (canCheckChapa) {
            // Stamp first to prevent concurrent polls from both hitting Chapa
            await Payment.findByIdAndUpdate(payment._id, { lastChapaCheckAt: new Date() });
            try {
                const verification = await verifyPayment(payment.chapaReference);
                if (verification.data.status === 'success') {
                    // Store Chapa's actual reference for refunds
                    payment.chapaReference = verification.data.reference;
                    await payment.save();

                    const newAppointment = await processSuccessfulPayment(payment);
                    return res.json({
                        status: 'COMPLETED',
                        appointmentId: newAppointment || null,
                        totalAmount: payment.totalAmount,
                        debtCleared: payment.debtAmount,
                        bookingFeePaid: payment.bookingFee,
                        completedAt: payment.completedAt,
                        refundedAt: payment.refundedAt,
                        refundReference: payment.refundReference
                    });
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
async function processSuccessfulPayment(payment: any): Promise<any> {
    try {
        // Idempotency guard: atomically claim this payment for processing.
        // If webhook and checkPaymentStatus fire concurrently, only one wins.
        const claimed = await Payment.findOneAndUpdate(
            { _id: payment._id, status: 'PENDING' },
            { $set: { status: 'PROCESSING' } }
        );
        if (!claimed) {
            console.warn(`[Payment] processSuccessfulPayment called twice for ${payment._id} — skipping duplicate`);
            return;
        }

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

        // Atomically assign a unique queue number using the AppointmentSlot counter.
        // { new: true } returns the post-increment value — each concurrent caller gets
        // a different number since MongoDB serialises $inc on a single document.
        const { serviceId, appointmentDate } = payment.appointmentData;
        const datePart = appointmentDate.split('T')[0];

        const slotForQueue = await AppointmentSlot.findOneAndUpdate(
            { serviceId, appointmentDate },
            { $inc: { lastQueueNumber: 1 } },
            { returnDocument: 'after' }
        );
        const queueNumber = slotForQueue?.lastQueueNumber ?? 1;

        // Create appointment
        const { platformShare, providerShare } = FinancialService.calculateBookingFeeSplit(payment.bookingFee);
        const appointment = await Appointment.create([{
            userId: payment.userId,
            serviceId: payment.appointmentData.serviceId,
            appointmentDate: payment.appointmentData.appointmentDate,
            queueNumber,
            providerName: payment.appointmentData.providerName,
            subCity: payment.appointmentData.subCity,
            woreda: payment.appointmentData.woreda,
            slotInterval: payment.appointmentData.slotInterval,
            bookingFee: payment.bookingFee,
            bookingFeeStatus: 'PAID',
            platformShare,
            providerShare,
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

        // Dispatch SSE events immediately (sync, no delay)
        sendToUser(String(payment.userId), 'payment-success', {
            appointmentId: appointment[0]._id,
            queueNumber: appointment[0].queueNumber,
            totalPaid: payment.totalAmount,
            debtCleared: payment.debtAmount
        });
        sendQueueUpdate(String(serviceId));

        // Fire-and-forget: provider cache invalidation, notification (Telegram/SMS), audit
        void (async () => {
            try {
                const [service, user] = await Promise.all([
                    Service.findById(serviceId).select('providerUserId name').lean(),
                    User.findById(payment.userId).select('phone telegramChatId preferredLanguage').lean()
                ]);

                if (service) {
                    await invalidateProviderCaches(String((service as any).providerUserId));
                }

                if (user && (user as any).phone && service) {
                    const ethiopianDate = formatEthiopianDateForSMS(appointment[0].appointmentDate);
                    const pad = (n: number) => String(n).padStart(3, '0');
                    const lang: 'am' | 'en' = (user as any).preferredLanguage || 'am';
                    const queueNum = appointment[0].queueNumber;
                    const serviceName = (service as any).name;

                    let notified = false;
                    if ((user as any).telegramChatId) {
                        const tgMessages = {
                            am: `✅ <b>ቀጠሮዎ ተረጋግጧል!</b>\n\n📋 አገልግሎት: <b>${serviceName}</b>\n🎫 ተራ ቁጥር: <b>#${pad(queueNum)}</b>\n📅 ቀን: ${ethiopianDate}\n\nተርዎ ሲደርስ እናሳውቀዎታለን። 🇪🇹`,
                            en: `✅ <b>Appointment Confirmed!</b>\n\n📋 Service: <b>${serviceName}</b>\n🎫 Queue: <b>#${pad(queueNum)}</b>\n📅 Date: ${ethiopianDate}\n\nWe'll notify you when your turn is near. 🇪🇹`,
                        };
                        const tgSent = await sendTelegramMessage((user as any).telegramChatId, tgMessages[lang], 'HTML');
                        if (tgSent) notified = true;
                    }
                    if (!notified) {
                        await sendBookingConfirmation((user as any).phone, (service as any).name, ethiopianDate, queueNum, lang);
                    }
                }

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
            } catch (err: any) {
                console.error('[processSuccessfulPayment] Post-payment error:', err.message);
            }
        })();

        return appointment[0];
    } catch (error) {
        throw error;
    }
}

export default {
    initializeBookingPayment,
    chapaWebhook,
    checkPaymentStatus
};