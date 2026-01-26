import express from 'express';
import cors from 'cors';
import authRoutes from './routes/auth.routes';
import appointmentRoutes from './routes/appointment.routes';
import serviceRoutes from './routes/service.routes';
import statsRoutes from './routes/stats.routes';
import walletRoutes from './routes/wallet.routes';
import userRoutes from './routes/user.routes';
import payoutRoutes from './routes/payout.routes';
import subscriptionRoutes from './routes/subscription.routes';
import platformRoutes from './routes/platform.routes';
import providerRoutes from './routes/provider.routes';
import eventRoutes from './routes/events.routes';
import publicRoutes from './routes/public.routes';
import errorHandler from "./middleware/errorHandler";
import { createApiLimiter } from './middleware/rateLimit';

const app = express();
const corsOrigin = process.env.CORS_ORIGIN || 'http://localhost:5173';
app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(express.json());
app.use('/api', createApiLimiter());

app.use('/api/auth', authRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api/users', userRoutes);
app.use('/api/payouts', payoutRoutes);
app.use('/api/subscriptions', subscriptionRoutes);
app.use('/api/platform', platformRoutes);
app.use('/api/providers', providerRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/public', publicRoutes);
app.use(errorHandler);

export default app;
