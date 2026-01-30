import Service from '../models/Service.js';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
dotenv.config();

const services = [
    // Bole Sub-City
    { name: 'Passport & Immigration Service', subCity: 'Bole', woreda: '03', providerName: 'Main Department for Immigration and Nationality Affairs', slotInterval: 20, status: 'ACTIVE' },
    { name: 'Ethiopian Electric Utility - Payment', subCity: 'Bole', woreda: '05', providerName: 'Ethiopian Electric Utility', slotInterval: 15, status: 'ACTIVE' },
    { name: 'Vital Events Registration (Birth/Marriage)', subCity: 'Bole', woreda: '01', providerName: 'Bole Sub-City Administration', slotInterval: 30, status: 'ACTIVE' },
    { name: 'Bole Bulshala Health Center', subCity: 'Bole', woreda: '02', providerName: 'Ministry of Health', slotInterval: 30, status: 'ACTIVE' },

    // Kirkos Sub-City
    { name: 'Addis Ababa Water and Sewerage Authority', subCity: 'Kirkos', woreda: '02', providerName: 'AAWSA', slotInterval: 15, status: 'ACTIVE' },
    { name: 'Ministry of Revenue - Tax Payment', subCity: 'Kirkos', woreda: '04', providerName: 'Ministry of Revenue', slotInterval: 20, status: 'ACTIVE' },
    { name: 'Ethio Telecom - Customer Service', subCity: 'Kirkos', woreda: '08', providerName: 'Ethio Telecom', slotInterval: 15, status: 'ACTIVE' },
    { name: 'Kirkos Sub-City Administration Office', subCity: 'Kirkos', woreda: '01', providerName: 'Kirkos Sub-City Administration', slotInterval: 30, status: 'ACTIVE' },

    // Arada Sub-City
    { name: 'Vital Events Registration', subCity: 'Arada', woreda: '01', providerName: 'Arada Sub-City Administration', slotInterval: 30, status: 'ACTIVE' },
    { name: 'Commercial Bank of Ethiopia - Piassa Branch', woreda: '02', subCity: 'Arada', providerName: 'Commercial Bank of Ethiopia', slotInterval: 10, status: 'ACTIVE' },
    { name: 'Arada Health Center', subCity: 'Arada', woreda: '04', providerName: 'Ministry of Health', slotInterval: 30, status: 'ACTIVE' },

    // Lideta Sub-City
    { name: 'Federal High Court - Appointment', subCity: 'Lideta', woreda: '03', providerName: 'Federal High Court', slotInterval: 30, status: 'ACTIVE' },
    { name: 'Lideta Sub-City Land Management', subCity: 'Lideta', woreda: '05', providerName: 'Lideta Sub-City Administration', slotInterval: 45, status: 'ACTIVE' },
    { name: 'Balcha Hospital Registration', subCity: 'Lideta', woreda: '09', providerName: 'Balcha Hospital', slotInterval: 20, status: 'ACTIVE' },

    // Yeka Sub-City
    { name: 'Yeka Health Center', subCity: 'Yeka', woreda: '07', providerName: 'Ministry of Health', slotInterval: 30, status: 'ACTIVE' },
    { name: 'Yeka Sub-City Education Bureau', subCity: 'Yeka', woreda: '03', providerName: 'Yeka Sub-City Administration', slotInterval: 30, status: 'ACTIVE' },
    { name: 'Ethiopian Electric Utility - Megenagna', subCity: 'Yeka', woreda: '05', providerName: 'Ethiopian Electric Utility', slotInterval: 15, status: 'ACTIVE' },

    // Nifas Silk-Lafto Sub-City
    { name: 'Nifas Silk-Lafto Vital Events Office', subCity: 'Nifas Silk-Lafto', woreda: '02', providerName: 'Nifas Silk-Lafto Sub-City Administration', slotInterval: 30, status: 'ACTIVE' },
    { name: 'Lafto Health Center', subCity: 'Nifas Silk-Lafto', woreda: '05', providerName: 'Ministry of Health', slotInterval: 30, status: 'ACTIVE' },

    // Gullele Sub-City
    { name: 'St. Paulos Hospital Millennium Medical College', subCity: 'Gullele', woreda: '08', providerName: 'Ministry of Health', slotInterval: 40, status: 'ACTIVE' },
    { name: 'Gullele Sub-City Trade and Industry Office', subCity: 'Gullele', woreda: '01', providerName: 'Gullele Sub-City Administration', slotInterval: 30, status: 'ACTIVE' },

    // Akaki-Kality Sub-City
    { name: 'Kality Driver and Vehicle Licensing Office', subCity: 'Akaki-Kality', woreda: '04', providerName: 'Transport Authority', slotInterval: 30, status: 'ACTIVE' },
    { name: 'Akaki Health Center', subCity: 'Akaki-Kality', woreda: '01', providerName: 'Ministry of Health', slotInterval: 30, status: 'ACTIVE' },

    // Addis Ketema Sub-City
    { name: 'Merkato Health Center', subCity: 'Addis Ketema', woreda: '03', providerName: 'Ministry of Health', slotInterval: 30, status: 'ACTIVE' },
    { name: 'Addis Ketema Sub-City Revenue Office', subCity: 'Addis Ketema', woreda: '05', providerName: 'Addis Ketema Sub-City Administration', slotInterval: 20, status: 'ACTIVE' },

    // Kolfe Keranio Sub-City
    { name: 'Kolfe Keranio Vital Events Registration', subCity: 'Kolfe Keranio', woreda: '09', providerName: 'Kolfe Keranio Sub-City Administration', slotInterval: 30, status: 'ACTIVE' },
    { name: 'Alert Hospital Registration', subCity: 'Kolfe Keranio', woreda: '07', providerName: 'Ministry of Health', slotInterval: 30, status: 'ACTIVE' }
];

mongoose.connect(process.env.MONGO_URI!).then(async () => {
    await Service.deleteMany({});
    await Service.insertMany(services);
    console.log('Services seeded successfully!');
    process.exit(0);
});
