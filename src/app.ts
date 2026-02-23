import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import compression from 'compression';
import helmet from 'helmet';
import authRoutes from './routes/auth.routes.js';
import appointmentRoutes from './routes/appointment.routes.js';
import serviceRoutes from './routes/service.routes.js';
import statsRoutes from './routes/stats.routes.js';
import walletRoutes from './routes/wallet.routes.js';
import paymentRoutes from './routes/payment.routes.js';
import userRoutes from './routes/user.routes.js';
import payoutRoutes from './routes/payout.routes.js';
import platformRoutes from './routes/platform.routes.js';
import providerRoutes from './routes/provider.routes.js';
import eventRoutes from './routes/events.routes.js';
import publicRoutes from './routes/public.routes.js';
import auditRoutes from './routes/audit.routes.js';
import adminRoutes from './routes/admin.routes.js';
import disputeRoutes from './routes/dispute.routes.js';
import healthRoutes from './routes/health.routes.js';
import adminRateLimitRoutes from './routes/admin.rateLimit.routes.js';
import telegramRoutes from './routes/telegram.routes.js';
import errorHandler from "./middleware/errorHandler.js";
import { createApiLimiter } from './middleware/rateLimit.js';
import { performanceMonitor } from './middleware/performance.js';
import maintenanceMode, { healthCheck } from './middleware/maintenance.js';
import { ethiopianDateMiddleware } from './middleware/ethiopianDate.js';

const app = express();

app.set('trust proxy', true);

// Security headers - HSTS, X-Frame-Options, XSS protection, etc.
app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false, // Managed by frontend/CDN
}));

// Accept comma-separated origins so multiple deployments (custom domain + Vercel preview) all work
const corsOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173')
    .split(',').map(o => o.trim()).filter(Boolean);
app.use(cors({
    origin: (origin, callback) => {
        // Allow server-to-server requests (no Origin header) and listed origins
        if (!origin || corsOrigins.includes(origin)) {
            callback(null, true);
        } else {
            callback(new Error(`CORS: origin ${origin} not allowed`));
        }
    },
    credentials: true,
}));
app.use(express.json({ limit: '10mb' }));

// Response compression middleware for bandwidth optimization
app.use(compression({
    filter: (req, res) => {
        if (req.headers['x-no-compression']) {
            return false;
        }
        return compression.filter(req, res);
    },
    level: 6,
    threshold: 1024
}));

app.use(ethiopianDateMiddleware);

app.get('/health', healthCheck);
app.get('/api/status', healthCheck);
app.get('/ready', (_req, res) => {
    if (mongoose.connection.readyState === 1) {
        res.status(200).json({ status: 'ready' });
    } else {
        res.status(503).json({ status: 'not ready' });
    }
});

app.use('/api', maintenanceMode);

// Rate limiting - protects API from abuse
app.use('/api', createApiLimiter());
console.log('[Rate Limit] Enabled: 100 requests per minute per IP (Redis-backed)');

// Performance monitoring - logs slow requests (>100ms)
app.use(performanceMonitor);

app.use('/api/auth', authRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/users', userRoutes);
app.use('/api/payouts', payoutRoutes);
app.use('/api/platform', platformRoutes);
app.use('/api/providers', providerRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', disputeRoutes);
app.use('/api/health', healthRoutes);
app.use('/api/admin/rate-limit', adminRateLimitRoutes);
app.use('/api/telegram', telegramRoutes);
app.use(errorHandler);

export default app;
