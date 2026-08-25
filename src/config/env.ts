import dotenv from 'dotenv';
dotenv.config();

const requiredVars = ['PORT', 'MONGO_URI', 'JWT_SECRET'];
requiredVars.forEach(v => {
    if (!process.env[v]) throw new Error(`Environment variable ${v} is required`);
});

export const PORT = process.env.PORT!;
export const MONGO_URI = process.env.MONGO_URI!;
export const JWT_SECRET = process.env.JWT_SECRET!;
export const DEFAULT_PAGE_LIMIT = Number(process.env.DEFAULT_PAGE_LIMIT || 10);

/**
 * Whether the public service catalogue is restricted to providers holding a
 * current subscription.
 *
 * Defaults to true, preserving the paid gate. Set REQUIRE_ACTIVE_SUBSCRIPTION
 * to "false" while the platform is pre-revenue so that test providers — and
 * providers onboarded before any subscription record exists — are listed.
 * Booking is not subscription-gated, so this alone controls visibility.
 */
export const REQUIRE_ACTIVE_SUBSCRIPTION = process.env.REQUIRE_ACTIVE_SUBSCRIPTION !== 'false';

export const NO_SHOW_GRACE_MINUTES = Number(process.env.NO_SHOW_GRACE_MINUTES || 15);
export const NO_SHOW_MARK_AFTER_MINUTES = Number(process.env.NO_SHOW_MARK_AFTER_MINUTES || 30);

export const CHAPA_SECRET_KEY = process.env.CHAPA_SECRET_KEY || '';
export const CHAPA_PUBLIC_KEY = process.env.CHAPA_PUBLIC_KEY || '';
export const CHAPA_WEBHOOK_SECRET = process.env.CHAPA_WEBHOOK_SECRET || '';
export const CHAPA_CALLBACK_URL = process.env.CHAPA_CALLBACK_URL || 'http://localhost:5000/api/webhooks/chapa';
export const CHAPA_RETURN_URL = process.env.CHAPA_RETURN_URL || 'http://localhost:3000/payment-success';
export const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';