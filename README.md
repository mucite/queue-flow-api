# QueueFlow - Smart Queue & Appointment Management System

[![Node.js](https://img.shields.io/badge/Node.js-20+-green.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9+-blue.svg)](https://www.typescriptlang.org/)
[![MongoDB](https://img.shields.io/badge/MongoDB-7+-green.svg)](https://www.mongodb.com/)
[![License](https://img.shields.io/badge/License-Proprietary-red.svg)]()

A production-ready Smart Queue and Appointment Management System designed for Woreda-level public services in Addis Ababa, Ethiopia.

## 📋 Table of Contents

- [Overview](#overview)
- [Key Features](#key-features)
- [Technology Stack](#technology-stack)
- [Getting Started](#getting-started)
- [Documentation](#documentation)
- [Architecture](#architecture)
- [Deployment](#deployment)
- [Contributing](#contributing)

## 🎯 Overview

QueueFlow modernizes public service delivery by providing:

- **Online Appointment Booking** - Citizens schedule visits in advance
- **Real-Time Queue Management** - Live status tracking and notifications
- **Operational Dashboards** - Data-driven insights for management
- **Multi-Role Access** - Admin, Provider, Staff, and Customer portals
- **Bilingual Support** - Amharic and English localization

**Status:** ✅ Production-ready, fully deployed, and operational

## ✨ Key Features

### For Citizens
- 📅 Book appointments online
- 📱 SMS notifications and reminders
- 🔍 Real-time queue position tracking
- ⏱️ Predictable wait times
- 🚶 Walk-in support available

### For Service Providers
- 🏢 Multi-service management
- 👥 Staff account creation and assignment
- 📊 Performance analytics
- ⚙️ Flexible service configuration
- 💰 Subscription and payment management

### For Staff
- 🖥️ Digital queue management
- 📞 Call next in queue
- ✅ Mark appointments complete/missed
- 🆘 Assist with walk-in bookings
- 📋 Desk assignment system

### For Administrators
- 🎯 System-wide oversight
- ✔️ Approve/decline services
- 📈 Comprehensive statistics
- 👤 User management
- 📜 Complete audit logs
- ⚖️ Dispute resolution

## 🛠 Technology Stack

**Backend:**
- Node.js 20+ with TypeScript
- Express.js 5
- MongoDB 7 (with Mongoose ODM)
- Redis 7 (caching & rate limiting)

**Authentication & Security:**
- JWT tokens
- bcrypt password hashing
- Two-factor authentication (TOTP)
- Role-based access control
- Comprehensive audit logging

**Payment & Communication:**
- Chapa payment gateway
- SMS service integration
- QR code generation

**DevOps:**
- Docker & Docker Compose
- Multi-stage builds
- Health checks
- Railway deployment ready

## 🚀 Getting Started

### Prerequisites

- Node.js 20+
- MongoDB 7+
- Redis 7+
- npm or yarn

### Installation

1. **Clone the repository**
```bash
git clone https://github.com/mucite/queue-flow-api.git
cd queue-flow-api
```

2. **Install dependencies**
```bash
npm install
```

3. **Configure environment**
```bash
cp .env.example .env
# Edit .env with your configuration
```

4. **Start MongoDB and Redis**
```bash
docker-compose up -d mongodb redis
```

5. **Run development server**
```bash
npm run dev
```

6. **Build for production**
```bash
npm run build
npm start
```

### Docker Deployment

```bash
# Start all services (MongoDB, Redis, Backend)
docker-compose up -d

# View logs
docker-compose logs -f backend

# Stop all services
docker-compose down
```

## 📚 Documentation

- **[One-Page Proposal](ITDB_ONE_PAGE_PROPOSAL.md)** - 📄 Single-page proposal for ITDB (print-ready)
- **[Executive Summary](EXECUTIVE_SUMMARY.md)** - Quick overview for decision-makers
- **[Concept Note](CONCEPT_NOTE.md)** - Comprehensive system documentation
- **[API Routes](#api-routes)** - Available endpoints and features

### API Routes

The system provides comprehensive REST APIs:

- `/api/auth` - Authentication (register, login, OTP)
- `/api/appointments` - Appointment management
- `/api/services` - Service catalog
- `/api/users` - User management
- `/api/admin` - Admin operations
- `/api/provider` - Provider portal
- `/api/stats` - Analytics and reporting
- `/api/payments` - Payment processing
- `/api/wallet` - Wallet transactions
- `/api/public` - Public queue displays
- `/health` - System health check

## 🏗 Architecture

```
┌──────────────────────────────────────────┐
│          Client Applications              │
│   (Web, Mobile, Public Displays)         │
└──────────────────┬───────────────────────┘
                   │
                   ▼
┌──────────────────────────────────────────┐
│         Express.js API Server            │
│  ┌────────────────────────────────────┐  │
│  │  Auth │ Appointments │ Services    │  │
│  │  Stats │ Payments │ Queue │ Users   │  │
│  └────────────────────────────────────┘  │
└──────────┬────────────────┬──────────────┘
           │                │
           ▼                ▼
    ┌──────────┐      ┌─────────┐
    │ MongoDB  │      │  Redis  │
    │  (Data)  │      │ (Cache) │
    └──────────┘      └─────────┘
           │
           ▼
    ┌──────────────┐
    │ External APIs│
    │ (Chapa, SMS) │
    └──────────────┘
```

### Key Components

- **Authentication System** - Progressive entry (phone + OTP), optional FIN verification
- **Queue Management** - Real-time tracking, SSE updates, smart notifications
- **Payment System** - Chapa integration, wallet management, subscription handling
- **Analytics Engine** - Real-time metrics, historical trends, performance tracking
- **Job Scheduler** - Automated tasks (SMS, cleanup, subscriptions)
- **Audit System** - Comprehensive logging, security events, compliance

## 🌐 Deployment

### Production Deployment (Railway)

The system is configured for Railway deployment:

```bash
# Ensure railway.toml is configured
# Push to main branch to trigger deployment
git push origin main
```

### Environment Variables

Required environment variables (see `.env.example`):

- `MONGO_URI` - MongoDB connection string
- `JWT_SECRET` - Secret for JWT tokens
- `REDIS_URL` - Redis connection (optional, defaults to localhost)
- `CHAPA_SECRET_KEY` - Chapa payment API key
- `SMS_API_KEY` - SMS service API key
- `ENCRYPTION_KEY` - For encrypting sensitive data

### Health Monitoring

Health check endpoint: `GET /health`

Returns:
```json
{
  "status": "OK",
  "timestamp": "2026-02-09T12:00:00.000Z",
  "uptime": 3600,
  "database": "connected",
  "redis": "connected"
}
```

## 🔐 Security Features

- **Authentication:** JWT-based with refresh tokens
- **Password Security:** bcrypt hashing
- **Two-Factor Auth:** TOTP with backup codes
- **Rate Limiting:** Distributed via Redis
- **Input Validation:** express-validator
- **SQL Injection Protection:** Mongoose ODM
- **XSS Protection:** Sanitized inputs
- **Audit Logging:** Complete action trail
- **Role-Based Access:** Fine-grained permissions

## 📊 Performance

- **Connection Pooling:** 100 max, 10 min connections
- **Response Caching:** Redis-backed
- **Query Optimization:** Indexed MongoDB queries
- **Compression:** gzip middleware
- **Horizontal Scaling:** Stateless design

## 🌍 Localization

Supported languages:
- **English** (`en.json`)
- **Amharic** (`am.json`)

Add new languages by creating locale files in `src/locales/`.

## 🧪 Testing

```bash
# Run tests
npm test

# Run tests in watch mode
npm run test:watch

# Generate coverage report
npm run test:coverage
```

## 📝 Scripts

- `npm run dev` - Start development server with hot reload
- `npm run build` - Build TypeScript to JavaScript
- `npm start` - Start production server
- `npm test` - Run test suite
- `npm run monitor:redis` - Monitor Redis connections
- `npm run clear:rate-limits` - Clear rate limit data
- `npm run analyze:audits` - Analyze audit logs
- `npm run cleanup:audits` - Clean old audit logs

## 🤝 Contributing

This is a proprietary project developed for Addis Ababa public services. For inquiries or collaboration, please contact the project maintainer.

## 📄 License

Proprietary - Available for government use under agreement.

## 👤 Author

**Ethiopian Technologist**
- Registered business in Ethiopia
- Purpose-built for Addis Ababa service challenges
- Commitment to Ethiopian digital transformation

## 📞 Support

For technical support during pilot deployment:
- Repository: https://github.com/mucite/queue-flow-api
- Issues: GitHub Issues
- Documentation: See `CONCEPT_NOTE.md` and `EXECUTIVE_SUMMARY.md`

## 🎯 Roadmap

- [x] Core queue management
- [x] Appointment scheduling
- [x] Payment integration
- [x] SMS notifications
- [x] Analytics dashboards
- [x] Multi-role access
- [x] Production deployment
- [ ] Fayda integration (national ID)
- [ ] Mobile app (iOS/Android)
- [ ] Multi-city expansion
- [ ] Advanced analytics (ML-based predictions)
- [ ] Public API for third-party integrations

---

**Version:** 1.0.0  
**Status:** Production-Ready  
**Last Updated:** February 9, 2026
