/**
 * Free the phone, TIN and Telegram ID held by users deleted before deletion
 * started releasing them.
 *
 * Those three fields carry unique indexes, so a soft-deleted row kept blocking
 * the same person from registering again ("phone already registered"). New
 * deletions release them (see utils/softDelete); this clears
 * the rows deleted earlier. Originals move to deletedPhone /
 * deletedLicenseNumber / deletedTelegramId. Safe to re-run: a row whose phone
 * is already a placeholder is skipped.
 *
 *   npm run release:deleted-identifiers            # report, change nothing
 *   npm run release:deleted-identifiers -- --write
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
import User from '../src/models/User';
import { softDeleteUpdate } from '../src/utils/softDelete';

dotenv.config();

async function main() {
    const write = process.argv.includes('--write');
    const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
    if (!uri) throw new Error('MONGO_URI is not set');

    await mongoose.connect(uri);
    console.log(`\nConnected. Mode: ${write ? 'WRITE' : 'dry run'}\n`);

    const held = await User.find({
        deletedAt: { $ne: null },
        phone: { $not: /^deleted:/ },
    })
        .select('_id role phone licenseNumber telegramId deletedAt deletedBy')
        .lean();

    console.log(`${held.length} deleted user(s) still holding a phone:`);
    for (const u of held) {
        console.log(`  ${u._id}  ${u.role.padEnd(8)}  ${u.phone}${u.licenseNumber ? `  TIN ${u.licenseNumber}` : ''}${u.telegramId ? '  +telegram' : ''}`);
    }

    if (write) {
        for (const u of held) {
            // Keep the original deletion time and actor; only release the identifiers
            const update = softDeleteUpdate(u as any, u.deletedBy, { deletedAt: u.deletedAt });
            await User.updateOne({ _id: u._id }, update);
        }
        console.log(`\nReleased ${held.length}.`);
    } else if (held.length) {
        console.log('\nDry run — re-run with --write to release them.');
    }

    await mongoose.disconnect();
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
