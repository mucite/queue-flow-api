/**
 * Database Wipe Script — drops EVERY collection in the DB MONGO_URI points to.
 *
 * SAFETY: refuses to run unless CONFIRM_WIPE=yes is set.
 *
 * Usage (with the target database's MONGO_URI loaded):
 *   CONFIRM_WIPE=yes tsx src/seed/wipeAll.ts
 *
 * After wiping, create the first admin:
 *   tsx src/seed/adminSeed.ts create --phone 0911... --password ... --first ... --father ...
 */

import 'dotenv/config';
import mongoose from 'mongoose';

async function main() {
    const uri = process.env.MONGO_URI;
    if (!uri) {
        console.error('❌ MONGO_URI is not set');
        process.exit(1);
    }

    if (process.env.CONFIRM_WIPE !== 'yes') {
        console.error('❌ Refusing to wipe. Set CONFIRM_WIPE=yes to proceed.');
        console.error('   Example: CONFIRM_WIPE=yes tsx src/seed/wipeAll.ts');
        process.exit(1);
    }

    await mongoose.connect(uri);
    const db = mongoose.connection.db;
    if (!db) {
        console.error('❌ Failed to open database');
        process.exit(1);
    }

    console.log(`✅ Connected to database: ${db.databaseName}`);

    const collections = await db.listCollections().toArray();
    if (collections.length === 0) {
        console.log('ℹ️  Database is already empty.');
        await mongoose.disconnect();
        return;
    }

    console.log(`\n🗑  Dropping ${collections.length} collection(s):`);
    for (const c of collections) {
        await db.dropCollection(c.name);
        console.log(`   - ${c.name}`);
    }

    console.log('\n✅ All collections dropped.');
    await mongoose.disconnect();
}

main().catch(err => {
    console.error('❌ Error:', err.message);
    process.exit(1);
});
