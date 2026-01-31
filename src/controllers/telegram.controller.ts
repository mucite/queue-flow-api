import { Request, Response } from 'express';
import User from '../models/User.js';
import Service from '../models/Service.js';
import Appointment from '../models/Appointment.js';
import {
    verifyTelegramWebAppData,
    parseTelegramUser,
    sendTelegramMessage,
    getBotInfo
} from '../services/telegram.service.js';
import { logAudit, getClientIp } from '../utils/audit.js';

interface AuthRequest extends Request {
    user?: any;
}

/**
 * Link Telegram account with phone number
 * Called from Telegram Mini App during first-time setup
 *
 * POST /api/telegram/link-account
 * Body: {
 *   initData: string (Telegram WebApp initData),
 *   phone: string
 * }
 */
export const linkTelegramAccount = async (req: Request, res: Response) => {
    try {
        let { initData, phone } = req.body;

        if (!initData || !phone) {
            return res.status(400).json({
                message: 'Missing required fields: initData, phone'
            });
        }

        // Validate Ethiopian phone number format: 10 digits starting with 09 or 07
        phone = phone.trim();

        if (phone.length !== 10) {
            return res.status(400).json({
                message: 'INVALID_PHONE_LENGTH',
                error: 'Phone number must be exactly 10 digits'
            });
        }

        if (!phone.startsWith('09') && !phone.startsWith('07')) {
            return res.status(400).json({
                message: 'INVALID_PHONE_PREFIX',
                error: 'Phone number must start with 09 or 07'
            });
        }

        if (!/^\d{10}$/.test(phone)) {
            return res.status(400).json({
                message: 'INVALID_PHONE_FORMAT',
                error: 'Phone number must contain only digits'
            });
        }

        // Convert to international format for database lookup
        const phoneInternational = '+251' + phone.substring(1);

        // Verify Telegram data authenticity
        const isValid = verifyTelegramWebAppData(initData);
        if (!isValid) {
            return res.status(403).json({
                message: 'Invalid Telegram data. Please try again from Telegram app.'
            });
        }

        // Parse Telegram user
        const telegramUser = parseTelegramUser(initData);
        if (!telegramUser) {
            return res.status(400).json({
                message: 'Could not parse Telegram user data'
            });
        }

        // Find user by phone (check both formats)
        const user = await User.findOne({
            $or: [
                { phone: phoneInternational },
                { phone: phone }
            ]
        });
        if (!user) {
            // SECURITY: Don't create new users via Telegram
            // Users MUST register on web with FIN verification first
            return res.status(404).json({
                message: 'ACCOUNT_NOT_FOUND',
                error: 'No account found with this phone number. Please register on the web first with your Fayda ID (FIN).',
                requiresWebRegistration: true,
                registrationUrl: process.env.FRONTEND_URL || 'https://teraye.com/fin-auth'
            });
        }

        // Check if user has verified FIN
        if (!user.fin) {
            return res.status(403).json({
                message: 'FIN_NOT_VERIFIED',
                error: 'Your account needs FIN verification. Please complete registration on the web.',
                requiresFIN: true,
                verificationUrl: `${process.env.FRONTEND_URL || 'https://teraye.com'}/fin-verify`
            });
        }

        // Only allow CUSTOMER accounts to link with Telegram
        if (user.role !== 'CUSTOMER') {
            return res.status(403).json({
                message: 'INVALID_ACCOUNT_TYPE',
                error: 'Only customer accounts can be linked to Telegram. This is a staff/provider account.'
            });
        }

        // Link existing FIN-verified customer to Telegram
        user.telegramChatId = telegramUser.id;
        user.telegramUsername = telegramUser.username;
        user.telegramLinkedAt = new Date();
        user.isPhoneVerified = true; // Mark as verified via Telegram
        await user.save();

        await logAudit({
            userId: user._id,
            userRole: user.role,
            action: 'TELEGRAM_ACCOUNT_LINKED',
            resource: 'User',
            resourceId: user._id,
            details: {
                telegramChatId: telegramUser.id,
                telegramUsername: telegramUser.username
            },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        res.json({
            message: 'Telegram account linked successfully',
            user: {
                _id: user._id,
                firstName: user.firstName,
                fatherName: user.fatherName,
                grandfatherName: user.grandfatherName,
                phone: user.phone,
                fin: user.fin,
                telegramChatId: user.telegramChatId,
                telegramUsername: user.telegramUsername,
                walletDebt: user.walletDebt,
                isPhoneVerified: user.isPhoneVerified
            }
        });
    } catch (error: any) {
        console.error('Telegram link error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get user info from Telegram
 * Called from mini app to fetch user data
 *
 * POST /api/telegram/user-info
 * Body: { initData: string }
 */
export const getTelegramUserInfo = async (req: Request, res: Response) => {
    try {
        const { initData } = req.body;

        if (!initData) {
            return res.status(400).json({ message: 'Missing initData' });
        }

        // Verify Telegram data
        const isValid = verifyTelegramWebAppData(initData);
        if (!isValid) {
            return res.status(403).json({ message: 'Invalid Telegram data' });
        }

        // Parse Telegram user
        const telegramUser = parseTelegramUser(initData);
        if (!telegramUser) {
            return res.status(400).json({ message: 'Could not parse user data' });
        }

        // Find linked user
        const user = await User.findOne({ telegramChatId: telegramUser.id });

        res.json({
            telegramUser,
            linkedUser: user ? {
                _id: user._id,
                firstName: user.firstName,
                fatherName: user.fatherName,
                grandfatherName: user.grandfatherName,
                phone: user.phone,
                fin: user.fin,
                role: user.role,
                walletDebt: user.walletDebt,
                isPhoneVerified: user.isPhoneVerified
            } : null
        });
    } catch (error: any) {
        console.error('[Telegram] Get Telegram user error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get services for Telegram mini app
 * Public endpoint for browsing services
 *
 * GET /api/telegram/services?subCity=xxx&woreda=xxx
 */
export const getTelegramServices = async (req: Request, res: Response) => {
    try {
        const { subCity, woreda, category } = req.query;

        const filter: any = {
            status: 'ACTIVE',
            deletedAt: null
        };

        if (subCity) filter.subCity = subCity;
        if (woreda) filter.woreda = woreda;
        if (category) filter.category = category;

        const services = await Service.find(filter)
            .select('name subCity woreda category bookingFee deskCount slotInterval address startTime endTime')
            .sort({ name: 1 })
            .limit(50);

        res.json({ services });
    } catch (error: any) {
        console.error('Get Telegram services error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get available time slots for a service on a specific date
 *
 * GET /api/telegram/available-slots?serviceId=xxx&date=2025-02-01
 */
export const getAvailableSlots = async (req: Request, res: Response) => {
    try {
        const { serviceId, date } = req.query;

        if (!serviceId || !date) {
            return res.status(400).json({
                message: 'Missing required parameters: serviceId, date'
            });
        }

        // Get service
        const service = await Service.findById(serviceId);
        if (!service) {
            return res.status(404).json({ message: 'Service not found' });
        }

        if (service.status !== 'ACTIVE') {
            return res.status(400).json({ message: 'Service is not active' });
        }

        // Parse date
        const selectedDate = new Date(date as string);
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        // Can't book in the past
        if (selectedDate < today) {
            return res.json({ availableSlots: [] });
        }

        // Get service settings
        const startTime = service.startTime || '08:00';
        const endTime = service.endTime || '17:00';
        const slotInterval = service.slotInterval || 30;
        const deskCount = service.deskCount || 1;

        // Calculate all possible time slots
        const [startHour, startMin] = startTime.split(':').map(Number);
        const [endHour, endMin] = endTime.split(':').map(Number);
        const startMinutes = startHour * 60 + startMin;
        const endMinutes = endHour * 60 + endMin;

        const slots: Array<{
            time: string;
            available: boolean;
            capacity: number;
            booked: number;
        }> = [];

        // Generate all slots
        for (let minutes = startMinutes; minutes < endMinutes; minutes += slotInterval) {
            const hour = Math.floor(minutes / 60);
            const min = minutes % 60;
            const timeStr = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;

            // Create datetime for this slot
            const slotDate = new Date(selectedDate);
            slotDate.setHours(hour, min, 0, 0);

            // Skip past slots if today
            const now = new Date();
            if (selectedDate.toDateString() === now.toDateString() && slotDate <= now) {
                continue;
            }

            slots.push({
                time: timeStr,
                available: true,
                capacity: deskCount,
                booked: 0
            });
        }

        // Get existing bookings for this date
        const dateStr = selectedDate.toISOString().split('T')[0];
        const dayStart = `${dateStr}T00:00:00.000Z`;
        const dayEnd = `${dateStr}T23:59:59.999Z`;

        const bookings = await Appointment.find({
            serviceId,
            appointmentDate: { $gte: dayStart, $lt: dayEnd },
            status: { $in: ['WAITING', 'SERVING'] }
        });

        // Count bookings per time slot
        const bookingCounts: { [key: string]: number } = {};
        bookings.forEach(booking => {
            const bookingDate = new Date(booking.appointmentDate);
            const hour = bookingDate.getHours();
            const min = bookingDate.getMinutes();
            const timeKey = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
            bookingCounts[timeKey] = (bookingCounts[timeKey] || 0) + 1;
        });

        // Update slot availability
        slots.forEach(slot => {
            slot.booked = bookingCounts[slot.time] || 0;
            slot.available = slot.booked < slot.capacity;
        });

        res.json({
            date: dateStr,
            serviceId,
            serviceName: service.name,
            startTime,
            endTime,
            slotInterval,
            capacity: deskCount,
            availableSlots: slots.filter(s => s.available),
            allSlots: slots
        });
    } catch (error: any) {
        console.error('Get available slots error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Get user appointments via Telegram
 *
 * POST /api/telegram/my-appointments
 * Body: { initData: string }
 */
export const getTelegramAppointments = async (req: Request, res: Response) => {
    try {
        const { initData } = req.body;

        if (!initData) {
            return res.status(400).json({ message: 'Missing initData' });
        }

        // Verify and get user
        const isValid = verifyTelegramWebAppData(initData);
        if (!isValid) {
            return res.status(403).json({ message: 'Invalid Telegram data' });
        }

        const telegramUser = parseTelegramUser(initData);
        if (!telegramUser) {
            return res.status(400).json({ message: 'Could not parse user data' });
        }

        const user = await User.findOne({ telegramChatId: telegramUser.id });
        if (!user) {
            return res.status(404).json({ message: 'Account not linked. Please link your phone first.' });
        }

        // Get upcoming appointments
        const now = new Date().toISOString();
        const appointments = await Appointment.find({
            userId: user._id,
            appointmentDate: { $gte: now },
            status: { $in: ['WAITING', 'SERVING'] }
        })
            .populate('serviceId', 'name subCity woreda address')
            .sort({ appointmentDate: 1 })
            .limit(10);

        res.json({ appointments });
    } catch (error: any) {
        console.error('Get Telegram appointments error:', error);
        res.status(500).json({ message: error.message });
    }
};

/**
 * Telegram webhook handler
 * Handles bot commands and notifications
 *
 * POST /api/telegram/webhook
 */
export const telegramWebhook = async (req: Request, res: Response) => {
    try {
        const update = req.body;

        // Handle /start command
        if (update.message?.text?.startsWith('/start')) {
            const chatId = update.message.chat.id;
            const startParam = update.message.text.split(' ')[1]; // Get start parameter for tracking

            console.log(`[Telegram] /start from chat ${chatId}${startParam ? ` (source: ${startParam})` : ''}`);

            // Send welcome message
            const welcomeMessage = `🎯 <b>Welcome to Tera Queue Bot!</b>
ተራ - Skip the line! Book your spot.

<b>What you can do:</b>
📋 Browse available services
📅 Book appointments instantly
⏰ Get FREE instant notifications
💰 Secure mobile payment

<b>Quick Start:</b>
1️⃣ Click the menu button below
2️⃣ Link your phone number
3️⃣ Start booking!

Ready to get started? 👇`;

            await sendTelegramMessage(chatId, welcomeMessage, 'HTML');

            // Log source for analytics if provided
            if (startParam) {
                console.log(`[Telegram] Bot started from source: ${startParam}`);
            }
        }

        // Acknowledge webhook
        res.json({ ok: true });
    } catch (error: any) {
        console.error('Telegram webhook error:', error);
        res.json({ ok: false });
    }
};


/**
 * Initialize booking payment for Telegram users
 * Uses Chapa mobile payment (same as web app)
 *
 * POST /api/telegram/initialize-booking
 * Body: {
 *   initData: string,
 *   serviceId: string,
 *   appointmentDate: string (ISO)
 * }
 */
export const initializeTelegramBooking = async (req: Request, res: Response) => {
    try {
        const { initData, serviceId, appointmentDate } = req.body;

        if (!initData || !serviceId || !appointmentDate) {
            return res.status(400).json({
                message: 'Missing required fields: initData, serviceId, appointmentDate'
            });
        }

        // Verify Telegram data
        const isValid = verifyTelegramWebAppData(initData);
        if (!isValid) {
            return res.status(403).json({ message: 'Invalid Telegram data' });
        }

        // Get Telegram user
        const telegramUser = parseTelegramUser(initData);
        if (!telegramUser) {
            return res.status(400).json({ message: 'Could not parse Telegram user' });
        }

        // Get linked user
        const user = await User.findOne({ telegramChatId: telegramUser.id });
        if (!user) {
            return res.status(404).json({
                message: 'Account not linked. Please link your phone number first.'
            });
        }

        // SECURITY: User must have verified FIN (enforced during linking)
        if (!user.fin) {
            return res.status(403).json({
                message: 'FIN_VERIFICATION_REQUIRED',
                error: 'Your account needs FIN verification. Please complete registration on the web.',
                requiresFIN: true,
                verificationUrl: `${process.env.FRONTEND_URL || 'https://teraye.com'}/fin-verify`
            });
        }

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

        // Check for existing appointment
        const nowIso = new Date().toISOString();
        const existingBooking = await Appointment.findOne({
            userId: user._id,
            serviceId,
            appointmentDate: { $gte: nowIso },
            status: { $in: ['WAITING', 'SERVING'] }
        });

        if (existingBooking) {
            return res.status(400).json({
                message: 'You already have an upcoming appointment for this service.'
            });
        }

        // Import required modules
        const Payment = (await import('../models/Payment.js')).default;
        const { generateTxRef, initializePayment, sanitizeChapaDescription } = await import('../services/chapa.service.js');
        const { DEFAULT_BOOKING_FEE } = await import('../config/env.js');

        // Calculate amounts
        const bookingFee = service.bookingFee || DEFAULT_BOOKING_FEE;
        const debtAmount = user.walletDebt || 0;
        const totalAmount = debtAmount + bookingFee;

        // Generate transaction reference
        const txRef = generateTxRef();

        // Set reservation expiry (5 minutes)
        const reservationExpiry = new Date(Date.now() + 5 * 60 * 1000);

        // Check capacity
        const capacity = service.deskCount || 1;
        const datePart = appointmentDate.split('T')[0];
        const dayStart = `${datePart}T00:00:00.000Z`;
        const dayEnd = `${datePart}T23:59:59.999Z`;
        const slotInterval = service.slotInterval || 30;
        const startTime = service.startTime || '08:00';
        const endTime = service.endTime || '17:00';
        const startMinutes = parseInt(startTime.split(':')[0]) * 60 + parseInt(startTime.split(':')[1]);
        const endMinutes = parseInt(endTime.split(':')[0]) * 60 + parseInt(endTime.split(':')[1]);
        const totalPossibleSlots = Math.floor((endMinutes - startMinutes) / slotInterval) + 1;
        const maxDayCapacity = totalPossibleSlots * capacity;

        const existingBookings = await Appointment.countDocuments({
            serviceId,
            appointmentDate: { $gte: dayStart, $lt: dayEnd },
            status: { $in: ['WAITING', 'SERVING'] }
        });

        const activeReservations = await Payment.countDocuments({
            'appointmentData.serviceId': serviceId,
            'appointmentData.appointmentDate': { $gte: dayStart, $lt: dayEnd },
            status: 'PENDING',
            reservedUntil: { $gt: new Date() }
        });

        const totalOccupied = existingBookings + activeReservations;

        if (totalOccupied >= maxDayCapacity) {
            return res.status(400).json({
                message: 'This day is fully booked. Please select another date.'
            });
        }

        // Create payment record
        const payment = await Payment.create({
            userId: user._id,
            appointmentData: {
                serviceId,
                appointmentDate,
                providerName: service.providerName,
                subCity: service.subCity,
                woreda: service.woreda,
                slotInterval
            },
            totalAmount,
            debtAmount,
            bookingFee,
            chapaReference: txRef,
            status: 'PENDING',
            reservedUntil: reservationExpiry
        });

        // Initialize Chapa payment (mobile payment)
        const chapaDescription = sanitizeChapaDescription(
            debtAmount > 0
                ? `Booking: ${service.name} + Debt clearance`
                : `Booking: ${service.name}`
        );

        const chapaResult = await initializePayment({
            amount: totalAmount,
            email: user.email || `${user.phone}@tera.et`,
            phone: user.phone,
            firstName: user.firstName,
            lastName: user.fatherName || user.grandfatherName || 'Customer',
            txRef,
            returnUrl: `${process.env.FRONTEND_URL || 'https://teraye.com'}/telegram-payment-success?paymentId=${payment._id}`,
            customization: {
                title: 'Tera Booking', // Max 16 chars for Chapa
                description: chapaDescription
            }
        });

        if (chapaResult.status !== 'success' || !chapaResult.data?.checkout_url) {
            // Failed to initialize payment
            payment.status = 'FAILED';
            await payment.save();

            return res.status(500).json({
                message: 'Failed to initialize payment',
                error: chapaResult.message || 'Payment initialization failed'
            });
        }

        // Save Chapa checkout URL
        payment.chapaCheckoutUrl = chapaResult.data.checkout_url;
        await payment.save();

        await logAudit({
            userId: user._id,
            userRole: user.role,
            action: 'PAYMENT_INITIALIZE',
            resource: 'Payment',
            resourceId: payment._id,
            details: {
                telegramChatId: telegramUser.id,
                serviceId,
                totalAmount,
                bookingFee,
                debtAmount,
                method: 'CHAPA_MOBILE',
                source: 'TELEGRAM'
            },
            ip: getClientIp(req),
            userAgent: req.headers['user-agent']
        });

        res.json({
            paymentId: payment._id,
            totalAmount,
            debtAmount,
            bookingFee,
            txRef,
            chapaCheckoutUrl: chapaResult.data.checkout_url,
            message: debtAmount > 0
                ? `Payment initialized! Total: ${totalAmount} Br (including ${debtAmount} Br debt)`
                : `Payment initialized! Booking fee: ${bookingFee} Br`
        });
    } catch (error: any) {
        console.error('Telegram booking initialization error:', error);
        res.status(500).json({ message: error.message || 'Failed to initialize booking' });
    }
};

/**
 * Test Telegram bot connection
 * Admin endpoint to verify bot setup
 *
 * GET /api/telegram/test-bot
 */
export const testTelegramBot = async (_req: AuthRequest, res: Response) => {
    try {
        const botInfo = await getBotInfo();
        res.json(botInfo);
    } catch (error: any) {
        res.status(500).json({ error: error.message });
    }
};

export default {
    linkTelegramAccount,
    getTelegramUserInfo,
    getTelegramServices,
    getAvailableSlots,
    getTelegramAppointments,
    initializeTelegramBooking,
    telegramWebhook,
    testTelegramBot
};