import User from '../models/User.js';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

const seedUsers = async () => {
    try {
        await mongoose.connect(process.env.MONGO_URI!);
        console.log('Connected to MongoDB');

        // Optional: clear existing users if you want a fresh start
        // await User.deleteMany({});

        const adminPassword = await bcrypt.hash('admin123', 10);
        const staffPassword = await bcrypt.hash('staff123', 10);

        const users = [
            {
                firstName: 'Admin',
                fatherName: 'System',
                grandfatherName: 'Root',
                phone: '0900000000',
                fin: '0000 0000 0000',
                password: adminPassword,
                role: 'ADMIN'
            },
            {
                firstName: 'Staff',
                fatherName: 'User',
                grandfatherName: 'One',
                phone: '0911111111',
                fin: '1111 1111 1111',
                password: staffPassword,
                role: 'STAFF'
            }
        ];

        for (const u of users) {
            const exists = await User.findOne({ phone: u.phone });
            if (!exists) {
                await User.create(u);
                console.log(`User ${u.firstName} (${u.role}) created.`);
            } else {
                console.log(`User with phone ${u.phone} already exists.`);
            }
        }

        console.log('Seeding completed.');
        process.exit(0);
    } catch (error) {
        console.error('Error seeding users:', error);
        process.exit(1);
    }
};

seedUsers();
