import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

dotenv.config({ path: join(__dirname, '..', '.env') });

// Schemas
const UserSchema = new mongoose.Schema({
    firstName: String,
    fatherName: String,
    grandfatherName: String,
    phone: { type: String, unique: true },
    password: String,
    role: String,
    fin: String,
    isPhoneVerified: Boolean,
    walletBalance: Number,
    businessName: String,
    businessLicense: String,
    subscriptionStatus: String,
    subscriptionExpiry: Date,
    createdAt: { type: Date, default: Date.now }
});

const ServiceSchema = new mongoose.Schema({
    name: String,
    subCity: String,
    woreda: String,
    providerName: String,
    category: String,
    priority: Number,
    isActive: Boolean,
    slotInterval: Number,
    bookingFee: Number,
    deskCount: Number,
    status: String,
    providerUserId: mongoose.Schema.Types.ObjectId,
    address: String,
    availableDays: [Number],
    startTime: String,
    endTime: String,
    totalBookings: Number,
    avgWaitTime: Number,
    deletedAt: Date
});

const User = mongoose.model('User', UserSchema);
const Service = mongoose.model('Service', ServiceSchema);

async function seedTelegramServices() {
    try {
        console.log('🌱 Starting Telegram services seed...\n');

        const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/queueflowdb';
        await mongoose.connect(mongoUri);
        console.log('✅ Connected to MongoDB\n');

        // 1. Create test provider
        console.log('👤 Creating test provider...');
        let provider = await User.findOne({ phone: '+251911111111' });

        if (!provider) {
            const hashedPassword = await bcrypt.hash('Provider123!', 10);
            provider = await User.create({
                firstName: 'አበበ',
                fatherName: 'ከበደ',
                grandfatherName: 'ተስፋዬ',
                phone: '+251911111111',
                password: hashedPassword,
                role: 'PROVIDER',
                fin: 'FIN-PROV-987654321',
                isPhoneVerified: true,
                walletBalance: 0,
                businessName: 'ተራ አገልግሎት',
                businessLicense: 'BL-TEST-001',
                subscriptionStatus: 'ACTIVE',
                subscriptionExpiry: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000) // 1 year
            });
            console.log('✅ Provider created');
        } else {
            console.log('ℹ️  Provider already exists');
        }

        // 2. Create services
        console.log('\n🏢 Creating services...\n');

        const services = [
            {
                name: 'የፓስፖርት አዲስ ማመልከቻ - Passport New Application',
                subCity: 'Bole',
                woreda: '03',
                providerName: 'ተራ አገልግሎት',
                category: 'PASSPORT_IMMIGRATION',
                priority: 1,
                isActive: true,
                slotInterval: 30,
                bookingFee: 50,
                deskCount: 3,
                status: 'ACTIVE',
                providerUserId: provider._id,
                address: 'Bole, Near Edna Mall',
                availableDays: [1, 2, 3, 4, 5], // Monday to Friday
                startTime: '08:00',
                endTime: '17:00',
                totalBookings: 0,
                avgWaitTime: 0,
                deletedAt: null
            },
            {
                name: 'የመንጃ ፈቃድ ማደሳት - Driving License Renewal',
                subCity: 'Kirkos',
                woreda: '08',
                providerName: 'ተራ አገልግሎት',
                category: 'TRANSPORT_VEHICLES',
                priority: 1,
                isActive: true,
                slotInterval: 20,
                bookingFee: 30,
                deskCount: 2,
                status: 'ACTIVE',
                providerUserId: provider._id,
                address: 'Kirkos, Megenagna',
                availableDays: [1, 2, 3, 4, 5, 6], // Monday to Saturday
                startTime: '08:30',
                endTime: '16:30',
                totalBookings: 0,
                avgWaitTime: 0,
                deletedAt: null
            }
        ];

        let created = 0;
        let existing = 0;

        for (const serviceData of services) {
            const existingService = await Service.findOne({
                name: serviceData.name,
                providerUserId: provider._id
            });

            if (!existingService) {
                await Service.create(serviceData);
                console.log(`✅ Created: ${serviceData.name}`);
                console.log(`   📍 ${serviceData.subCity}, W${serviceData.woreda}`);
                console.log(`   💰 ${serviceData.bookingFee} ብር`);
                console.log(`   🏷️  ${serviceData.category}\n`);
                created++;
            } else {
                console.log(`ℹ️  Already exists: ${serviceData.name}\n`);
                existing++;
            }
        }

        // Summary
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        console.log('📊 Summary:');
        console.log(`✅ Services created: ${created}`);
        console.log(`ℹ️  Already existed: ${existing}`);
        console.log(`📱 Total services: ${services.length}`);
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

        console.log('🎯 Provider Account:');
        console.log(`📱 Phone: +251911111111 (0911111111)`);
        console.log(`🔑 Password: Provider123!`);
        console.log(`🏢 Business: ተራ አገልግሎት\n`);

        console.log('✅ Services are ACTIVE and ready for booking!');
        console.log('📲 Open Telegram mini app to see them!');

    } catch (error) {
        console.error('❌ Error:', error);
        process.exit(1);
    } finally {
        await mongoose.connection.close();
        console.log('\n👋 Database connection closed');
        process.exit(0);
    }
}

seedTelegramServices();
