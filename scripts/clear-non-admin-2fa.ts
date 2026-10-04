/**
 * Clear the 2FA secret, flag and backup codes left on non-admin accounts.
 *
 * 2FA is admin-only now: business login no longer challenges staff or
 * providers, so whatever they enrolled earlier is dead data. This removes it
 * so only admins carry 2FA. Admins are never touched. Safe to re-run.
 *
 *   npm run clear:non-admin-2fa            # report, change nothing
 *   npm run clear:non-admin-2fa -- --write
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
import User from '../src/models/User';

dotenv.config();

async function main() {
    const write = process.argv.includes('--write');
    const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
    if (!uri) throw new Error('MONGO_URI is not set');

    await mongoose.connect(uri);
    console.log(`\nConnected. Mode: ${write ? 'WRITE' : 'dry run'}\n`);

    const filter = {
        role: { $ne: 'ADMIN' },
        $or: [
            { twoFactorSecret: { $exists: true, $ne: null } },
            { twoFactorEnabled: { $ne: false } },
            { 'twoFactorBackupCodes.0': { $exists: true } },
        ],
    };

    const held = await User.find(filter).select('_id role phone').lean();

    console.log(`${held.length} non-admin user(s) with 2FA data:`);
    for (const u of held) {
        console.log(`  ${u._id}  ${u.role.padEnd(8)}  ${u.phone}`);
    }

    if (write) {
        const result = await User.updateMany(filter, {
            $set: { twoFactorEnabled: false, twoFactorBackupCodes: [] },
            $unset: { twoFactorSecret: '' },
        });
        console.log(`\nCleared ${result.modifiedCount}.`);
    } else if (held.length) {
        console.log('\nDry run — re-run with --write to clear them.');
    }

    await mongoose.disconnect();
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
