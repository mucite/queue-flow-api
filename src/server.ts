import mongoose from 'mongoose';
import dotenv from 'dotenv';
import app from './app';
import User from './models/User';
import Appointment from './models/Appointment';
import AppointmentSlot from './models/AppointmentSlot';
import ProviderPayout from './models/ProviderPayout';
import TopUpRequest from './models/TopUpRequest';
import ProviderSubscription from './models/ProviderSubscription';
import PlatformWithdrawal from './models/PlatformWithdrawal';
dotenv.config();

mongoose.connect(process.env.MONGO_URI!)
    .then(async ()=>{
        console.log(`MongoDB connected: ${mongoose.connection.name}`);
        console.log(`MongoDB URI: ${process.env.MONGO_URI}`);
        await User.syncIndexes();
        await Appointment.syncIndexes();
        await AppointmentSlot.syncIndexes();
        await ProviderPayout.syncIndexes();
        await TopUpRequest.syncIndexes();
        await ProviderSubscription.syncIndexes();
        await PlatformWithdrawal.syncIndexes();
        app.listen(process.env.PORT || 5000, ()=>console.log('Server running'));
    })
    .catch(err=>console.error(err));
