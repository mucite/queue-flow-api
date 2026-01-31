import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

dotenv.config({ path: join(__dirname, '..', '.env') });

const UserSchema = new mongoose.Schema({ phone: String, role: String });
const ServiceSchema = new mongoose.Schema({ providerUserId: mongoose.Schema.Types.ObjectId });
const AppointmentSchema = new mongoose.Schema({ userId: mongoose.Schema.Types.ObjectId });

const User = mongoose.model('User', UserSchema);
const Service = mongoose.model('Service', ServiceSchema);
const Appointment = mongoose.model('Appointment', AppointmentSchema);

async function deleteAll() {
    try {
        console.log('🗑️  Deleting all test data...\n');

        const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/queueflowdb';
        await mongoose.connect(mongoUri);
        console.log('✅ Connected to MongoDB\n');

        // Find test accounts
        const customer = await User.findOne({ phone: '+251933169421' });
        const provider = await User.findOne({ phone: '+251911111111' });

        let deletedCount = {
            appointments: 0,
            services: 0,
            users: 0
        };

        // Delete customer appointments
        if (customer) {
            const appointmentsResult = await Appointment.deleteMany({ userId: customer._id });
            deletedCount.appointments += appointmentsResult.deletedCount;
            console.log(`✅ Deleted ${appointmentsResult.deletedCount} customer appointments`);
        }

        // Delete provider services and their appointments
        if (provider) {
            const services = await Service.find({ providerUserId: provider._id });

            for (const service of services) {
                const appointmentsResult = await Appointment.deleteMany({ serviceId: service._id });
                deletedCount.appointments += appointmentsResult.deletedCount;
            }

            const servicesResult = await Service.deleteMany({ providerUserId: provider._id });
            deletedCount.services = servicesResult.deletedCount;
            console.log(`✅ Deleted ${servicesResult.deletedCount} services`);
        }

        // Delete users
        if (customer) {
            await User.deleteOne({ _id: customer._id });
            deletedCount.users++;
            console.log('✅ Deleted test customer');
        }

        if (provider) {
            await User.deleteOne({ _id: provider._id });
            deletedCount.users++;
            console.log('✅ Deleted test provider');
        }

        console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        console.log('📊 Total Deleted:');
        console.log(`👥 Users: ${deletedCount.users}`);
        console.log(`🏢 Services: ${deletedCount.services}`);
        console.log(`📅 Appointments: ${deletedCount.appointments}`);
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
        console.log('✅ All test data cleaned!');

    } catch (error) {
        console.error('❌ Error:', error);
        process.exit(1);
    } finally {
        await mongoose.connection.close();
        console.log('\n👋 Database connection closed');
        process.exit(0);
    }
}

deleteAll();
