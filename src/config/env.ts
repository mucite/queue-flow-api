import dotenv from 'dotenv';
dotenv.config();

const requiredVars = ['PORT', 'MONGO_URI', 'JWT_SECRET'];
requiredVars.forEach(v=>{
    if(!process.env[v]) throw new Error(`Environment variable ${v} is required`);
});

export const PORT = process.env.PORT!;
export const MONGO_URI = process.env.MONGO_URI!;
export const JWT_SECRET = process.env.JWT_SECRET!;
export const DEFAULT_BOOKING_FEE = Number(process.env.DEFAULT_BOOKING_FEE || 15);
export const DEFAULT_PAGE_LIMIT = Number(process.env.DEFAULT_PAGE_LIMIT || 10);
export const LAST_MINUTE_CANCEL_FEE = Number(process.env.LAST_MINUTE_CANCEL_FEE || 25);
export const LAST_MINUTE_CANCEL_WINDOW_HOURS = Number(process.env.LAST_MINUTE_CANCEL_WINDOW_HOURS || 12);
export const NO_SHOW_FEE = Number(process.env.NO_SHOW_FEE || 25);
export const PLATFORM_NO_SHOW_SHARE = Number(process.env.PLATFORM_NO_SHOW_SHARE || 5);
export const PROVIDER_NO_SHOW_SHARE = Number(process.env.PROVIDER_NO_SHOW_SHARE || 20);
export const PROVIDER_SUBSCRIPTION_FLAT = Number(process.env.PROVIDER_SUBSCRIPTION_FLAT || 1200);
export const PROVIDER_TRIAL_DAYS = Number(process.env.PROVIDER_TRIAL_DAYS || 30);
export const PROVIDER_TRIAL_SERVICES = Number(process.env.PROVIDER_TRIAL_SERVICES || 3);
