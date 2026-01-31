import Service from '../models/Service.js';

/**
 * MVP Service Seed Data
 * Phase 1: Critical 5 services with highest pain points
 * These services have the worst waiting lines and chaos in Addis Ababa
 */

const MVP_SERVICES = [
    // ===== PHASE 1: CRITICAL 3 (Week 1-4) =====
    {
        name: 'Passport Office',
        branch: 'Bole Branch',
        category: 'PASSPORT_IMMIGRATION',
        priority: 1 as const,
        isActive: true,
        goLiveDate: new Date(),

        // Location
        subCity: 'Bole',
        woreda: '03',
        address: 'Near Edna Mall',
        buildingName: 'Immigration Building',

        // Provider info
        providerName: 'Ministry of Foreign Affairs - Passport Department',

        // Capacity
        deskCount: 8,
        slotInterval: 20, // 20 minutes per person
        availableDays: [1, 2, 3, 4, 5], // Mon-Fri
        startTime: '08:00',
        endTime: '16:00',
        bookingFee: 50,

        status: 'ACTIVE'
    },
    {
        name: 'Driver License Center',
        branch: 'Megenagna Office',
        category: 'TRANSPORT_VEHICLES',
        priority: 1 as const,
        isActive: true,
        goLiveDate: new Date(),

        subCity: 'Bole',
        woreda: '12',
        address: 'Megenagna, Near Meskel Flower',
        buildingName: 'Transport Authority Building',

        providerName: 'Ethiopian Roads Authority',

        deskCount: 6,
        slotInterval: 30, // 30 minutes per person
        availableDays: [1, 2, 3, 4, 5],
        startTime: '08:30',
        endTime: '16:30',
        bookingFee: 50,

        status: 'ACTIVE'
    },
    {
        name: 'Birth Certificate Registration',
        branch: 'Bole Sub-city Office',
        category: 'CIVIL_REGISTRATION',
        priority: 1 as const,
        isActive: true,
        goLiveDate: new Date(),

        subCity: 'Bole',
        woreda: 'Central',
        address: 'Bole Sub-city Administration',
        buildingName: 'Vital Events Office',

        providerName: 'Addis Ababa City Administration - Vital Events',

        deskCount: 4,
        slotInterval: 15, // Quick process
        availableDays: [1, 2, 3, 4, 5],
        startTime: '08:00',
        endTime: '16:00',
        bookingFee: 30,

        status: 'ACTIVE'
    },

    // ===== PHASE 1: Add these next (Week 5-8) =====
    {
        name: 'Tax Clearance Services',
        branch: 'Bole Revenue Office',
        category: 'TAX_REVENUE',
        priority: 1 as const,
        isActive: false, // Not live yet

        subCity: 'Bole',
        woreda: '03',
        address: 'Near Millennium Hall',
        buildingName: 'Revenue Authority Building',

        providerName: 'Ethiopian Revenue and Customs Authority',

        deskCount: 5,
        slotInterval: 25,
        availableDays: [1, 2, 3, 4, 5],
        startTime: '08:00',
        endTime: '16:00',
        bookingFee: 50,

        status: 'PENDING'
    },
    {
        name: 'Black Lion Hospital',
        branch: 'Specialty Clinics',
        category: 'MAJOR_HOSPITALS',
        priority: 1 as const,
        isActive: false,

        subCity: 'Lideta',
        woreda: '06',
        address: 'Tikur Anbessa Hospital',
        buildingName: 'Outpatient Department',

        providerName: 'Black Lion Specialized Hospital',

        deskCount: 10,
        slotInterval: 30,
        availableDays: [1, 2, 3, 4, 5, 6], // Mon-Sat
        startTime: '08:00',
        endTime: '17:00',
        bookingFee: 40,

        status: 'PENDING'
    },

    // ===== PHASE 2: Scale to 10 Services (Month 3-4) =====
    {
        name: 'Immigration Office',
        branch: 'Arat Kilo',
        category: 'PASSPORT_IMMIGRATION',
        priority: 2 as const,
        isActive: false,

        subCity: 'Arada',
        woreda: '08',
        address: 'Arat Kilo, Near Sidist Kilo',
        buildingName: 'Immigration Main Office',

        providerName: 'Ministry of Immigration - Main Office',

        deskCount: 6,
        slotInterval: 25,
        availableDays: [1, 2, 3, 4, 5],
        startTime: '08:00',
        endTime: '16:00',
        bookingFee: 50,

        status: 'PENDING'
    },
    {
        name: 'Birth Certificate Registration',
        branch: 'Kirkos Sub-city Office',
        category: 'CIVIL_REGISTRATION',
        priority: 2 as const,
        isActive: false,

        subCity: 'Kirkos',
        woreda: 'Central',
        address: 'Kirkos Sub-city Administration',
        buildingName: 'Vital Events Office',

        providerName: 'Addis Ababa City Administration - Vital Events',

        deskCount: 3,
        slotInterval: 15,
        availableDays: [1, 2, 3, 4, 5],
        startTime: '08:00',
        endTime: '16:00',
        bookingFee: 30,

        status: 'PENDING'
    },
    {
        name: 'Vehicle Registration Center',
        branch: 'Lebu Office',
        category: 'TRANSPORT_VEHICLES',
        priority: 2 as const,
        isActive: false,

        subCity: 'Gulele',
        woreda: '09',
        address: 'Lebu, Near Sheger Park',
        buildingName: 'Vehicle Registration Office',

        providerName: 'Ethiopian Roads Authority',

        deskCount: 5,
        slotInterval: 35,
        availableDays: [1, 2, 3, 4, 5],
        startTime: '08:30',
        endTime: '16:30',
        bookingFee: 50,

        status: 'PENDING'
    },
    {
        name: 'St. Paul\'s Hospital',
        branch: 'Millennium Medical College',
        category: 'MAJOR_HOSPITALS',
        priority: 2 as const,
        isActive: false,

        subCity: 'Gulele',
        woreda: '07',
        address: 'Swaziland Street',
        buildingName: 'St. Paul Hospital Millennium Medical College',

        providerName: 'St. Paul\'s Hospital',

        deskCount: 8,
        slotInterval: 30,
        availableDays: [1, 2, 3, 4, 5, 6],
        startTime: '08:00',
        endTime: '17:00',
        bookingFee: 40,

        status: 'PENDING'
    },
    {
        name: 'Business License Registration',
        branch: 'Addis Ketema Office',
        category: 'BUSINESS_TRADE',
        priority: 2 as const,
        isActive: false,

        subCity: 'Addis Ketema',
        woreda: 'Central',
        address: 'Merkato Area',
        buildingName: 'Trade and Industry Office',

        providerName: 'Ministry of Trade and Regional Integration',

        deskCount: 4,
        slotInterval: 30,
        availableDays: [1, 2, 3, 4, 5],
        startTime: '08:00',
        endTime: '16:00',
        bookingFee: 50,

        status: 'PENDING'
    }
];

export const seedMvpServices = async () => {
    try {
        console.log('🌱 Seeding MVP services...');

        for (const serviceData of MVP_SERVICES) {
            // Check if service already exists (by name and branch)
            const existing = await Service.findOne({
                name: serviceData.name,
                branch: serviceData.branch,
                deletedAt: null
            });

            if (existing) {
                console.log(`   ⏭️  Service already exists: ${serviceData.name} - ${serviceData.branch}`);
                continue;
            }

            const service = await Service.create(serviceData);
            console.log(`   ✅ Created: ${service.name} - ${service.branch} (Priority ${service.priority}, Active: ${service.isActive})`);
        }

        // Summary
        const activeServices = await Service.countDocuments({ isActive: true, deletedAt: null });
        const pendingServices = await Service.countDocuments({ isActive: false, deletedAt: null });

        console.log('\n📊 Service Summary:');
        console.log(`   🟢 Active services: ${activeServices}`);
        console.log(`   🟡 Pending services: ${pendingServices}`);
        console.log('✅ MVP services seeded successfully!\n');

    } catch (error: any) {
        console.error('❌ Error seeding MVP services:', error.message);
        throw error;
    }
};

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
    (async () => {
        const { connectDatabase } = await import('../config/database.js');
        const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/service-queue';
        await connectDatabase(mongoUri);
        await seedMvpServices();
        process.exit(0);
    })();
}