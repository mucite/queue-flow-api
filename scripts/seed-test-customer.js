import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load environment variables
dotenv.config({ path: join(__dirname, '..', '.env') });

// User Schema (simplified for seeding)
const UserSchema = new mongoose.Schema({
    firstName: String,
    fatherName: String,
    grandfatherName: String,
    phone: { type: String, unique: true },
    password: String,
    role: { type: String, enum: ['CUSTOMER', 'PROVIDER', 'ADMIN', 'STAFF'], default: 'CUSTOMER' },
    fin: String,
    isPhoneVerified: { type: Boolean, default: false },
    walletBalance: { type: Number, default: 0 },
    walletDebt: { type: Number, default: 0 },
    telegramChatId: Number,
    telegramUsername: String,
    telegramLinkedAt: Date,
    createdAt: { type: Date, default: Date.now }
});

const User = mongoose.model('User', UserSchema);

async function seedTestCustomer() {
    try {
        console.log('🌱 Starting seed script...');

        // Connect to MongoDB
        const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/queueflowdb';
        console.log('📦 Connecting to MongoDB...');
        await mongoose.connect(mongoUri);
        console.log('✅ Connected to MongoDB');

        // Check if user already exists
        const existingUser = await User.findOne({ phone: '+251933169421' });
        if (existingUser) {
            console.log('⚠️  Test customer already exists!');
            console.log('📱 Phone: +251933169421');
            console.log('🆔 FIN: ' + existingUser.fin);
            console.log('👤 Name: ' + existingUser.firstName);
            console.log('\n💡 You can delete and re-run this script if needed.');
            process.exit(0);
        }

        // Create test customer
        const hashedPassword = await bcrypt.hash('Test1234!', 10);

        const testCustomer = await User.create({
            firstName: 'ሙሴ',
            fatherName: 'ተስፋዬ',
            grandfatherName: 'አበበ',
            phone: '+251933169421',
            password: hashedPassword,
            role: 'CUSTOMER',
            fin: 'FIN-TEST-123456789', // Fake FIN for testing
            isPhoneVerified: true,
            walletBalance: 0,
            walletDebt: 0
        });

        console.log('\n✅ Test customer created successfully!\n');
        console.log('📋 Account Details:');
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        console.log('👤 Name: ሙሴ ተስፋዬ አበበ');
        console.log('📱 Phone: +251933169421 (or 0933169421)');
        console.log('🔑 Password: Test1234!');
        console.log('🆔 FIN: FIN-TEST-123456789 (fake)');
        console.log('✅ Phone Verified: Yes');
        console.log('✅ FIN Verified: Yes');
        console.log('💰 Wallet Balance: 0 Birr');
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
        console.log('🎯 You can now link this account in Telegram!');
        console.log('📲 Enter: 0933169421 in the Telegram mini app\n');

    } catch (error) {
        console.error('❌ Error seeding test customer:', error);
        process.exit(1);
    } finally {
        await mongoose.connection.close();
        console.log('👋 Database connection closed');
        process.exit(0);
    }
}

// Run the seed script
seedTestCustomer();
