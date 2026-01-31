import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load environment variables
dotenv.config({ path: join(__dirname, '..', '.env') });

// User Schema (simplified)
const UserSchema = new mongoose.Schema({
    phone: String
});

const User = mongoose.model('User', UserSchema);

async function deleteTestCustomer() {
    try {
        console.log('🗑️  Deleting test customer...');

        // Connect to MongoDB
        const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/queueflowdb';
        await mongoose.connect(mongoUri);
        console.log('✅ Connected to MongoDB');

        // Delete test customer
        const result = await User.deleteOne({ phone: '+251933169421' });

        if (result.deletedCount > 0) {
            console.log('✅ Test customer deleted successfully!');
            console.log('📱 Phone: +251933169421');
        } else {
            console.log('⚠️  Test customer not found (may have already been deleted)');
        }

    } catch (error) {
        console.error('❌ Error deleting test customer:', error);
        process.exit(1);
    } finally {
        await mongoose.connection.close();
        console.log('👋 Database connection closed');
        process.exit(0);
    }
}

// Run the delete script
deleteTestCustomer();
