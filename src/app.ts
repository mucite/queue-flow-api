import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import authRoutes from './routes/auth.routes';
import appointmentRoutes from './routes/appointment.routes';
import serviceRoutes from './routes/service.routes';
import statsRoutes from './routes/stats.routes';
import walletRoutes from './routes/wallet.routes';
import paymentRoutes from './routes/payment.routes';
import userRoutes from './routes/user.routes';
import payoutRoutes from './routes/payout.routes';
import subscriptionRoutes from './routes/subscription.routes';
import platformRoutes from './routes/platform.routes';
import providerRoutes from './routes/provider.routes';
import eventRoutes from './routes/events.routes';
import publicRoutes from './routes/public.routes';
import auditRoutes from './routes/audit.routes';
import adminRoutes from './routes/admin.routes';
import disputeRoutes from './routes/dispute.routes';
import verifaydaRoutes from './routes/verifayda.routes';
import errorHandler from "./middleware/errorHandler";
import { createApiLimiter } from './middleware/rateLimit';
import { performanceMonitor } from './middleware/performance';

const app = express();
const corsOrigin = process.env.CORS_ORIGIN || 'http://localhost:5173';
app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(express.json({ limit: '10mb' }));

// Health check endpoint (no rate limiting for monitoring)
app.get('/health', (req, res) => {
    const health = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        mongodb: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
        memory: process.memoryUsage(),
        environment: process.env.NODE_ENV || 'development',
    };
    const httpCode = health.mongodb === 'connected' ? 200 : 503;
    res.status(httpCode).json(health);
});

// Readiness probe (for k8s/docker)
app.get('/ready', (req, res) => {
    if (mongoose.connection.readyState === 1) {
        res.status(200).json({ status: 'ready' });
    } else {
        res.status(503).json({ status: 'not ready' });
    }
});

app.use('/api', createApiLimiter());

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
app.use(errorHandler);

export default app;
