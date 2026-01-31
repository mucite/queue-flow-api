import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

dotenv.config({ path: join(__dirname, '..', '.env') });

const UserSchema = new mongoose.Schema({ phone: String });
const ServiceSchema = new mongoose.Schema({ providerUserId: mongoose.Schema.Types.ObjectId });

const User = mongoose.model('User', UserSchema);
const Service = mongoose.model('Service', ServiceSchema);

async function deleteTelegramServices() {
    try {
        console.log('🗑️  Deleting test services and provider...\n');

        const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/queueflowdb';
        await mongoose.connect(mongoUri);
        console.log('✅ Connected to MongoDB\n');

        // Find provider
        const provider = await User.findOne({ phone: '+251911111111' });

        if (provider) {
            // Delete services
            const servicesResult = await Service.deleteMany({ providerUserId: provider._id });
            console.log(`✅ Deleted ${servicesResult.deletedCount} services`);

            // Delete provider
            await User.deleteOne({ _id: provider._id });
            console.log('✅ Deleted test provider');
        } else {
            console.log('ℹ️  Test provider not found');
        }

    } catch (error) {
        console.error('❌ Error:', error);
        process.exit(1);
    } finally {
        await mongoose.connection.close();
        console.log('\n👋 Database connection closed');
        process.exit(0);
    }
}

deleteTelegramServices();
