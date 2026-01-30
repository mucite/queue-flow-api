/**
 * Migration Script: Per-Service Subscriptions → Per-Provider Freemium
 *
 * This script migrates from the old per-service subscription model to the new
 * per-provider freemium model (FREE/PRO tiers).
 *
 * Run with: ts-node src/scripts/migrateToFreemium.ts
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
import ProviderSubscription from '../models/ProviderSubscription';
import Service from '../models/Service';

dotenv.config();

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/queue-system';

async function migrate() {
    try {
        // Connect to MongoDB
        await mongoose.connect(MONGO_URI);
        console.log('✅ Connected to MongoDB');

        // Get current period
        const now = new Date();
        const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        console.log(`📅 Current period: ${currentPeriod}`);

        // Find all services with their provider IDs
        const services = await Service.find({ deletedAt: null }).select('_id providerUserId');
        console.log(`📊 Found ${services.length} active services`);

        // Group services by provider
        const providerMap = new Map<string, any[]>();
        for (const service of services) {
            if (!service.providerUserId) continue;
            const providerId = String(service.providerUserId);
            if (!providerMap.has(providerId)) {
                providerMap.set(providerId, []);
            }
            providerMap.get(providerId)!.push(service);
        }

        console.log(`👥 Found ${providerMap.size} unique providers`);

        // Migrate each provider
        let migratedCount = 0;
        let skippedCount = 0;
        let errorCount = 0;

        for (const [providerId, providerServices] of providerMap.entries()) {
            try {
                // Check if provider already has a freemium subscription
                const existing = await ProviderSubscription.findOne({
                    providerId: new mongoose.Types.ObjectId(providerId),
                    period: currentPeriod
                });

                if (existing) {
                    console.log(`⏭️  Provider ${providerId} already has freemium subscription, skipping...`);
                    skippedCount++;
                    continue;
                }

                // Check old subscriptions for this provider's services
                const OldSubscription = mongoose.connection.collection('providersubscriptions');
                const oldSubs = await OldSubscription.find({
                    serviceId: { $in: providerServices.map(s => s._id) },
                    period: currentPeriod
                }).toArray();

                let tier: 'FREE' | 'PRO' = 'FREE';
                let status: 'ACTIVE' | 'PENDING' = 'ACTIVE';
                let amount = 0;
                let paidAt: Date | undefined;
                let txId: string | undefined;

                // If any service subscription was PAID, migrate as PRO
                const paidSubs = oldSubs.filter((sub: any) => sub.status === 'PAID');
                if (paidSubs.length > 0) {
                    tier = 'PRO';
                    status = 'ACTIVE';
                    amount = 1200; // Default PRO amount
                    paidAt = paidSubs[0].paidAt || new Date();
                    txId = paidSubs[0].txId;
                }
                // If any pending, mark as PRO PENDING
                else if (oldSubs.some((sub: any) => sub.status === 'PENDING')) {
                    tier = 'PRO';
                    status = 'PENDING';
                    amount = 1200;
                }
                // Otherwise, FREE tier
                else {
                    tier = 'FREE';
                    status = 'ACTIVE';
                    amount = 0;
                }

                // Calculate expiration for PRO
                const expiresAt = tier === 'PRO' && status === 'ACTIVE'
                    ? new Date(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)
                    : undefined;

                // Create new freemium subscription
                await ProviderSubscription.create({
                    providerId: new mongoose.Types.ObjectId(providerId),
                    period: currentPeriod,
                    tier,
                    amount,
                    status,
                    paidAt,
                    txId,
                    expiresAt,
                    autoRenew: tier === 'PRO',
                    createdAt: new Date(),
                    updatedAt: new Date()
                });

                console.log(`✅ Migrated provider ${providerId}: ${tier} (${providerServices.length} services)`);
                migratedCount++;

            } catch (error: any) {
                console.error(`❌ Error migrating provider ${providerId}:`, error.message);
                errorCount++;
            }
        }

        console.log('\n📊 Migration Summary:');
        console.log(`   ✅ Migrated: ${migratedCount} providers`);
        console.log(`   ⏭️  Skipped: ${skippedCount} providers (already migrated)`);
        console.log(`   ❌ Errors: ${errorCount} providers`);

        // Optional: Archive old subscriptions
        if (migratedCount > 0) {
            console.log('\n⚠️  Old per-service subscriptions are still in the database.');
            console.log('   You can keep them for historical records or delete them.');
            console.log('   To delete: db.providersubscriptions.deleteMany({ serviceId: { $exists: true } })');
        }

    } catch (error) {
        console.error('❌ Migration failed:', error);
        process.exit(1);
    } finally {
        await mongoose.disconnect();
        console.log('\n✅ Disconnected from MongoDB');
    }
}

// Run migration
if (require.main === module) {
    migrate()
        .then(() => {
            console.log('\n🎉 Migration completed successfully!');
            process.exit(0);
        })
        .catch((error) => {
            console.error('\n❌ Migration failed:', error);
            process.exit(1);
        });
}

export default migrate;