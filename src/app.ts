import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import authRoutes from './routes/auth.routes.js';
import appointmentRoutes from './routes/appointment.routes.js';
import serviceRoutes from './routes/service.routes.js';
import statsRoutes from './routes/stats.routes.js';
import walletRoutes from './routes/wallet.routes.js';
import paymentRoutes from './routes/payment.routes.js';
import userRoutes from './routes/user.routes.js';
import payoutRoutes from './routes/payout.routes.js';
import subscriptionRoutes from './routes/subscription.routes.js';
import platformRoutes from './routes/platform.routes.js';
import providerRoutes from './routes/provider.routes.js';
import eventRoutes from './routes/events.routes.js';
import publicRoutes from './routes/public.routes.js';
import auditRoutes from './routes/audit.routes.js';
import adminRoutes from './routes/admin.routes.js';
import disputeRoutes from './routes/dispute.routes.js';
import verifaydaRoutes from './routes/verifayda.routes.js';
import healthRoutes from './routes/health.routes.js';
import adminRateLimitRoutes from './routes/admin.rateLimit.routes.js';
import errorHandler from "./middleware/errorHandler.js";
import { createApiLimiter } from './middleware/rateLimit.js';
import { performanceMonitor } from './middleware/performance.js';
import maintenanceMode, { healthCheck } from './middleware/maintenance.js';
import { ethiopianDateMiddleware } from './middleware/ethiopianDate.js';

const app = express();

// Trust proxy to get real IP addresses (for nginx, load balancers, etc.)
app.set('trust proxy', true);

const corsOrigin = process.env.CORS_ORIGIN || 'http://localhost:5173';
app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(express.json({ limit: '10mb' }));

// Ethiopian date transformation - converts all Date objects in responses
app.use(ethiopianDateMiddleware);

// Fix duplicate /api prefix (common client-side error)
app.use((req, _res, next) => {
    if (req.path.startsWith('/api/api/')) {
        const correctedPath = req.path.replace('/api/api/', '/api/');
        console.log(`[Route Fix] Redirecting ${req.path} to ${correctedPath}`);
        req.url = correctedPath + (req.url.includes('?') ? req.url.substring(req.url.indexOf('?')) : '');
    }
    next();
});

// Health check endpoint (no rate limiting, no maintenance mode)
app.get('/health', healthCheck);

// Status endpoint (for maintenance mode info)
app.get('/api/status', healthCheck);

// Readiness probe (for k8s/docker)
app.get('/ready', (_req, res) => {
    if (mongoose.connection.readyState === 1) {
        res.status(200).json({ status: 'ready' });
    } else {
        res.status(503).json({ status: 'not ready' });
    }
});

// Maintenance mode - must be before routes
app.use('/api', maintenanceMode);

// Rate limiting (can be disabled for load testing)
if (process.env.LOAD_TEST_MODE !== 'true') {
    app.use('/api', createApiLimiter());
    console.log('[Rate Limit] Enabled: 100 requests per minute per IP (Redis-backed)');
} else {
    console.log('[Rate Limit] DISABLED for load testing');
}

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
app.use('/api/subscriptions', subscriptionRoutes);
app.use('/api/platform', platformRoutes);
app.use('/api/providers', providerRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', disputeRoutes);
app.use('/api/verifayda', verifaydaRoutes);
app.use('/api/health', healthRoutes);
app.use('/api/admin/rate-limit', adminRateLimitRoutes);
app.use(errorHandler);

export default app;
