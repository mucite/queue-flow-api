import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import { connectDatabase, closeDatabaseConnection } from '../config/database.js';

dotenv.config();

/**
 * Get administrator account credentials from environment variables
 */
function getAdminAccountFromEnv() {
    const requiredEnvVars = {
        firstName: process.env.ADMIN_FIRST_NAME,
        fatherName: process.env.ADMIN_FATHER_NAME,
        grandfatherName: process.env.ADMIN_GRANDFATHER_NAME,
        phone: process.env.ADMIN_PHONE,
        email: process.env.ADMIN_EMAIL,
        password: process.env.ADMIN_PASSWORD,
    };

    // Check for missing environment variables
    const missingVars = Object.entries(requiredEnvVars)
        .filter(([_, value]) => !value)
        .map(([key]) => `ADMIN_${key.replace(/([A-Z])/g, '_$1').toUpperCase().replace(/^ADMIN_ADMIN_/, 'ADMIN_')}`);

    if (missingVars.length > 0) {
        console.error('❌ Missing required environment variables:');
        missingVars.forEach(varName => console.error(`   - ${varName}`));
        console.error('\n💡 Please set these variables in your .env file');
        console.error('   See .env.example for reference\n');
        process.exit(1);
    }

    // Validate password strength
    const password = requiredEnvVars.password!;
    if (password.length < 8) {
        console.error('❌ ADMIN_PASSWORD must be at least 8 characters long\n');
        process.exit(1);
    }

    // Validate phone format (Ethiopian phone number)
    const phone = requiredEnvVars.phone!;
    if (!/^0[79]\d{8}$/.test(phone)) {
        console.error('❌ ADMIN_PHONE must be a valid Ethiopian phone number (10 digits starting with 09 or 07)\n');
        process.exit(1);
    }

    // Validate email format
    const email = requiredEnvVars.email!;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        console.error('❌ ADMIN_EMAIL must be a valid email address\n');
        process.exit(1);
    }

    return {
        firstName: requiredEnvVars.firstName!,
        fatherName: requiredEnvVars.fatherName!,
        grandfatherName: requiredEnvVars.grandfatherName!,
        phone: requiredEnvVars.phone!,
        email: requiredEnvVars.email!,
        password: requiredEnvVars.password!,
        role: 'ADMIN' as const,
    };
}

/**
 * Create administrator account in the database
 */
async function createAdminAccount() {
    try {
        console.log('🔐 Creating administrator account...\n');

        // Get admin credentials from environment variables
        const ADMIN_ACCOUNT = getAdminAccountFromEnv();

        // Check if account already exists (by phone or email)
        const existingAccount = await User.findOne({
            $or: [
                { phone: ADMIN_ACCOUNT.phone },
                { email: ADMIN_ACCOUNT.email }
            ]
        });

        if (existingAccount) {
            console.log('⚠️  Administrator account already exists:');
            const identifier = existingAccount.phone || existingAccount.email;
            console.log(`   - ${existingAccount.role}: ${identifier} (${existingAccount.firstName} ${existingAccount.fatherName})`);
            console.log('\n💡 Use --delete flag to remove existing account first\n');
            return;
        }

        // Hash password securely
        const salt = await bcrypt.genSalt(12); // Higher salt rounds for admin account
        const hashedPassword = await bcrypt.hash(ADMIN_ACCOUNT.password, salt);

        // Create admin account
        const admin = new User({
            ...ADMIN_ACCOUNT,
            password: hashedPassword,
        });
        await admin.save();

        console.log('✅ Administrator account created successfully!\n');
        console.log('📋 Account Details:');
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
        console.log('👑 ADMIN Account:');
        console.log(`   Phone:    ${ADMIN_ACCOUNT.phone}`);
        console.log(`   Email:    ${ADMIN_ACCOUNT.email}`);
        console.log(`   Name:     ${ADMIN_ACCOUNT.firstName} ${ADMIN_ACCOUNT.fatherName}`);
        console.log('');
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
        console.log('🔒 Security Note:');
        console.log('   - Password has been securely hashed');
        console.log('   - Consider removing admin credentials from .env after creation');
        console.log('   - Change the password immediately after first login\n');

    } catch (error) {
        console.error('❌ Error creating administrator account:', error);
        throw error;
    }
}

/**
 * Delete administrator account from the database
 */
async function deleteAdminAccount() {
    try {
        console.log('🗑️  Deleting administrator account...\n');

        // Get admin credentials from environment variables
        const ADMIN_ACCOUNT = getAdminAccountFromEnv();

        // Delete admin account
        const userResult = await User.deleteMany({
            $or: [
                { phone: ADMIN_ACCOUNT.phone },
                { email: ADMIN_ACCOUNT.email }
            ]
        });

        if (userResult.deletedCount === 0) {
            console.log('ℹ️  No administrator account found to delete\n');
        } else {
            console.log(`✅ Deleted ${userResult.deletedCount} administrator account(s)\n`);
        }

    } catch (error) {
        console.error('❌ Error deleting administrator account:', error);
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
            console.error('   Please set it in your .env file\n');
            process.exit(1);
        }

        // Connect to database
        await connectDatabase(process.env.MONGO_URI);

        // Parse command line arguments
        const args = process.argv.slice(2);
        const shouldDelete = args.includes('--delete') || args.includes('-d');
        const shouldCreate = args.includes('--create') || args.includes('-c') || args.length === 0;

        // Execute operations
        if (shouldDelete) {
            await deleteAdminAccount();
        }

        if (shouldCreate && !shouldDelete) {
            await createAdminAccount();
        } else if (shouldCreate && shouldDelete) {
            console.log('💡 Create operation skipped when delete flag is used\n');
            console.log('   To delete and recreate the administrator account, run:');
            console.log('   1. npm run create:admin -- --delete');
            console.log('   2. npm run create:admin\n');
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