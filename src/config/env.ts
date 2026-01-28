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

// Chapa Payment Gateway
export const CHAPA_SECRET_KEY = process.env.CHAPA_SECRET_KEY || '';
export const CHAPA_PUBLIC_KEY = process.env.CHAPA_PUBLIC_KEY || '';
export const CHAPA_WEBHOOK_SECRET = process.env.CHAPA_WEBHOOK_SECRET || '';
export const CHAPA_CALLBACK_URL = process.env.CHAPA_CALLBACK_URL || 'http://localhost:5000/api/webhooks/chapa';
export const CHAPA_RETURN_URL = process.env.CHAPA_RETURN_URL || 'http://localhost:3000/payment-success';

// VeriFayda/eSignet OIDC Configuration
export const VERIFAYDA_CLIENT_ID = process.env.VERIFAYDA_CLIENT_ID || '';
export const VERIFAYDA_AUTHORIZATION_ENDPOINT = process.env.VERIFAYDA_AUTHORIZATION_ENDPOINT || '';
export const VERIFAYDA_TOKEN_ENDPOINT = process.env.VERIFAYDA_TOKEN_ENDPOINT || '';
export const VERIFAYDA_USERINFO_ENDPOINT = process.env.VERIFAYDA_USERINFO_ENDPOINT || '';
export const VERIFAYDA_REDIRECT_URI = process.env.VERIFAYDA_REDIRECT_URI || 'http://localhost:3000/fin-verify/callback';
export const VERIFAYDA_CLIENT_ASSERTION_TYPE = process.env.VERIFAYDA_CLIENT_ASSERTION_TYPE || 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
export const VERIFAYDA_PRIVATE_KEY_BASE64 = process.env.VERIFAYDA_PRIVATE_KEY_BASE64 || '';
