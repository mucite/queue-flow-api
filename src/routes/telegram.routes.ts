import { Router } from 'express';
import {
    linkTelegramAccount,
    getTelegramUserInfo,
    getTelegramServices,
    getAvailableSlots,
    getTelegramAppointments,
    initializeTelegramBooking,
    telegramWebhook,
    testTelegramBot
} from '../controllers/telegram.controller.js';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';

const router = Router();

// Public routes - accessible from Telegram Mini App
router.post('/link-account', linkTelegramAccount);
router.post('/user-info', getTelegramUserInfo);
router.get('/services', getTelegramServices);
router.get('/available-slots', getAvailableSlots);
router.post('/my-appointments', getTelegramAppointments);
router.post('/initialize-booking', initializeTelegramBooking);

// Webhook route - for Telegram bot messages
router.post('/webhook', telegramWebhook);

// Admin routes - for testing
router.get('/test-bot', auth, role('ADMIN'), testTelegramBot);

export default router;