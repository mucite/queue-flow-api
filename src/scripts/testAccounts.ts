import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Service from '../models/Service.js';
import { connectDatabase, closeDatabaseConnection } from '../config/database.js';

dotenv.config();

/**
 * Test account credentials
 * These accounts are for testing purposes only
 */
const TEST_ACCOUNTS = {
    customer: {
        firstName: 'Test',
        fatherName: 'Customer',
        grandfatherName: 'Account',
        phone: '0911000001',
        email: 'customer@test.com',
        password: 'Test@123',
        role: 'CUSTOMER' as const,
    },
    admin: {
        firstName: 'Test',
        fatherName: 'Admin',
        grandfatherName: 'Account',
        phone: '0911000002',
        email: 'admin@test.com',
        password: 'Test@123',
        role: 'ADMIN' as const,
    },
    provider: {
        firstName: 'Test',
        fatherName: 'Provider',
        grandfatherName: 'Account',
        phone: '0911000003',
        email: 'provider@test.com',
        password: 'Test@123',
        role: 'PROVIDER' as const,
        businessName: 'Test Provider Business',
        licenseNumber: 'TEST-LIC-001',
        address: 'Test Address, Addis Ababa',
        providerSubCity: 'Bole',
        providerWoreda: '01',
    },
};

/**
 * Create test accounts in the database
 */
async function seedTestAccounts() {
    try {
        console.log('🌱 Seeding test accounts...\n');

        // Check if accounts already exist (by phone, email, or license number)
        const existingPhones = Object.values(TEST_ACCOUNTS).map(acc => acc.phone);
        const existingEmails = Object.values(TEST_ACCOUNTS).map(acc => acc.email).filter(Boolean);
        const existingLicenseNumbers = Object.values(TEST_ACCOUNTS)
            .filter(acc => 'licenseNumber' in acc)
            .map(acc => (acc as any).licenseNumber)
            .filter(Boolean);

        const existingAccounts = await User.find({
            $or: [
                { phone: { $in: existingPhones } },
                { email: { $in: existingEmails } },
                { licenseNumber: { $in: existingLicenseNumbers } }
            ]
        });

        if (existingAccounts.length > 0) {
            console.log('⚠️  Some test accounts already exist:');
            existingAccounts.forEach(acc => {
                const identifier = acc.phone || acc.email || (acc as any).licenseNumber;
                console.log(`   - ${acc.role}: ${identifier} (${acc.firstName} ${acc.fatherName})`);
            });
            console.log('\n💡 Run with --delete flag first to remove existing accounts\n');
            return;
        }

        // Hash password
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(TEST_ACCOUNTS.customer.password, salt);

        // Create accounts
        const accounts = [];

        // Create customer
        const customer = new User({
            ...TEST_ACCOUNTS.customer,
            password: hashedPassword,
        });
        accounts.push(customer.save());

        // Create admin
        const admin = new User({
            ...TEST_ACCOUNTS.admin,
            password: hashedPassword,
        });
        accounts.push(admin.save());

        // Create provider
        const provider = new User({
            ...TEST_ACCOUNTS.provider,
            password: hashedPassword,
        });
        accounts.push(provider.save());

        const createdAccounts = await Promise.all(accounts);

        // Create a test service for the provider
        const providerAccount = createdAccounts[2]; // Provider is the third account
        const testService = new Service({
            name: 'Test Service - Beauty Salon',
            category: 'BEAUTY_SALON',
            subCity: 'Bole',
            woreda: '01',
            providerName: TEST_ACCOUNTS.provider.businessName,
            providerUserId: providerAccount._id,
            address: TEST_ACCOUNTS.provider.address,
            buildingName: 'Test Building',
            slotInterval: 30,
            bookingFee: 50,
            deskCount: 2,
            status: 'ACTIVE',
            availableDays: [1, 2, 3, 4, 5], // Monday to Friday
            startTime: '09:00',
            endTime: '17:00',
            priority: 3,
            isActive: true
        });
        await testService.save();

        console.log('✅ Test accounts created successfully!\n');
        console.log('✅ Test service created for provider!\n');
        console.log('📋 Account Details:');
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

        console.log('👤 CUSTOMER Account:');
        console.log(`   Phone:    ${TEST_ACCOUNTS.customer.phone}`);
        console.log(`   Email:    ${TEST_ACCOUNTS.customer.email}`);
        console.log(`   Password: ${TEST_ACCOUNTS.customer.password}`);
        console.log('');

        console.log('👑 ADMIN Account:');
        console.log(`   Phone:    ${TEST_ACCOUNTS.admin.phone}`);
        console.log(`   Email:    ${TEST_ACCOUNTS.admin.email}`);
        console.log(`   Password: ${TEST_ACCOUNTS.admin.password}`);
        console.log('');

        console.log('🏢 PROVIDER Account:');
        console.log(`   Phone:    ${TEST_ACCOUNTS.provider.phone}`);
        console.log(`   Email:    ${TEST_ACCOUNTS.provider.email}`);
        console.log(`   Password: ${TEST_ACCOUNTS.provider.password}`);
        console.log(`   Business: ${TEST_ACCOUNTS.provider.businessName}`);
        console.log(`   Service:  Test Service - Beauty Salon (ACTIVE)`);
        console.log('');

        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
        console.log('💡 All accounts use the same password for testing convenience\n');

    } catch (error) {
        console.error('❌ Error seeding test accounts:', error);
        throw error;
    }
}

/**
 * Delete test accounts from the database
 */
async function deleteTestAccounts() {
    try {
        console.log('🗑️  Deleting test accounts and services...\n');

        const phones = Object.values(TEST_ACCOUNTS).map(acc => acc.phone);
        const emails = Object.values(TEST_ACCOUNTS).map(acc => acc.email).filter(Boolean);

        // Also include license number for provider accounts
        const licenseNumbers = Object.values(TEST_ACCOUNTS)
            .filter(acc => 'licenseNumber' in acc)
            .map(acc => (acc as any).licenseNumber)
            .filter(Boolean);

        // Find test accounts to get provider IDs
        const testAccounts = await User.find({
            $or: [
                { phone: { $in: phones } },
                { email: { $in: emails } },
                { licenseNumber: { $in: licenseNumbers } }
            ]
        }).select('_id role');

        const providerIds = testAccounts
            .filter(acc => acc.role === 'PROVIDER')
            .map(acc => acc._id);

        // Delete services belonging to test providers
        const serviceResult = await Service.deleteMany({
            providerUserId: { $in: providerIds }
        });

        // Delete test accounts
        const userResult = await User.deleteMany({
            $or: [
                { phone: { $in: phones } },
                { email: { $in: emails } },
                { licenseNumber: { $in: licenseNumbers } }
            ]
        });

        if (userResult.deletedCount === 0 && serviceResult.deletedCount === 0) {
            console.log('ℹ️  No test accounts or services found to delete\n');
        } else {
            console.log(`✅ Deleted ${userResult.deletedCount} test account(s)`);
            console.log(`✅ Deleted ${serviceResult.deletedCount} test service(s)\n`);
        }

    } catch (error) {
        console.error('❌ Error deleting test accounts:', error);
        throw error;
    }
}

/**
 * Main function
 */
async function main() {
    try {
        // Check MongoDB URI
        if (!process.env.MONGO_URI) {
            console.error('❌ MONGO_URI environment variable is not set');
            process.exit(1);
        }

        // Connect to database
        await connectDatabase(process.env.MONGO_URI);

        // Parse command line arguments
        const args = process.argv.slice(2);
        const shouldDelete = args.includes('--delete') || args.includes('-d');
        const shouldSeed = args.includes('--seed') || args.includes('-s') || args.length === 0;

        // Execute operations
        if (shouldDelete) {
            await deleteTestAccounts();
        }

        if (shouldSeed && !shouldDelete) {
            await seedTestAccounts();
        } else if (shouldSeed && shouldDelete) {
            console.log('💡 Seed operation skipped when delete flag is used\n');
            console.log('   To delete and recreate accounts, run:');
            console.log('   1. npm run seed:test -- --delete');
            console.log('   2. npm run seed:test\n');
        }

        // Close connection
        await closeDatabaseConnection();
        process.exit(0);

    } catch (error) {
        console.error('\n❌ Script failed:', error);
        await closeDatabaseConnection();
        process.exit(1);
    }
}

// Run the script
main();