import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import compression from 'compression';
import helmet from 'helmet';
import authRoutes from './routes/auth.routes.js';
import appointmentRoutes from './routes/appointment.routes.js';
import serviceRoutes from './routes/service.routes.js';
import statsRoutes from './routes/stats.routes.js';
import userRoutes from './routes/user.routes.js';
import providerRoutes from './routes/provider.routes.js';
import eventRoutes from './routes/events.routes.js';
import publicRoutes from './routes/public.routes.js';
import auditRoutes from './routes/audit.routes.js';
import adminRoutes from './routes/admin.routes.js';
import healthRoutes from './routes/health.routes.js';
import adminRateLimitRoutes from './routes/admin.rateLimit.routes.js';
import telegramRoutes from './routes/telegram.routes.js';
import subscriptionRoutes from './routes/subscription.routes.js';
import noShowRoutes from './routes/noShow.routes.js';
import embedRoutes from './routes/embed.routes.js';
import kioskRoutes from './routes/kiosk.routes.js';
import errorHandler from "./middleware/errorHandler.js";
import { createApiLimiter } from './middleware/rateLimit.js';
import { performanceMonitor } from './middleware/performance.js';
import maintenanceMode, { healthCheck } from './middleware/maintenance.js';
import { ethiopianDateMiddleware } from './middleware/ethiopianDate.js';

const app = express();

app.set('trust proxy', true);

app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false,
}));

const corsOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173')
    .split(',').map(o => o.trim()).filter(Boolean);
app.use(cors({
    origin: (origin, callback) => {
        if (!origin || corsOrigins.includes(origin)) {
            callback(null, true);
        } else {
            callback(new Error(`CORS: origin ${origin} not allowed`));
        }
    },
    credentials: true,
    exposedHeaders: ['X-Session-Token', 'X-Server-Time'],
}));

// The server's clock on every response. TVs and counter PCs often run with
// the wrong time, so they measure how long ago a number was called against
// this instead of against their own clock.
app.use((_req, res, next) => {
    res.setHeader('X-Server-Time', String(Date.now()));
    next();
});
app.use(express.json({
    limit: '10mb',
    verify: (req: any, _res, buf) => { req.rawBody = buf; }
}));

// Response compression middleware for bandwidth optimization
app.use(compression({
    filter: (req, res) => {
        if (req.headers['x-no-compression']) {
            return false;
        }
        // Never compress Server-Sent Events. text/event-stream is marked
        // compressible, so the default filter gzipped it: every small write sat
        // in zlib's buffer waiting for the 1024-byte threshold and no event ever
        // reached the client. Both /api/events and /api/public/queue/events were
        // silently dead, which is why clients fell back to aggressive polling.
        if (res.getHeader('Content-Type') === 'text/event-stream') {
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

app.use('/api', createApiLimiter());
console.log('[Rate Limit] Enabled: 100 requests per minute per IP (Redis-backed)');

app.use(performanceMonitor);

app.use('/api/auth', authRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/users', userRoutes);
app.use('/api/providers', providerRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/health', healthRoutes);
app.use('/api/admin/rate-limit', adminRateLimitRoutes);
app.use('/api/telegram', telegramRoutes);
app.use('/api/subscriptions', subscriptionRoutes);
app.use('/api/no-show', noShowRoutes);
app.use('/api/embed', embedRoutes);
app.use('/api/kiosk', kioskRoutes);
app.use(errorHandler);

export default app;
