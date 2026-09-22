/**
 * Give every service that is missing a public slug one.
 *
 * A service is only findable on the open web once it has a publicSlug: the
 * public directory, the sitemap and the embeddable widget all filter on it.
 * Both creation paths assign one, and activation does now too, but anything
 * created before slugs existed only ever got one if its provider happened to
 * open the dashboard's services tab, where the lazy backfill lives. Those
 * services are bookable and absent from search.
 *
 * This clears whatever is already stuck. It is safe to run repeatedly: an
 * existing slug is never regenerated, because the URL is published and changing
 * it would break links and discard any ranking it has earned.
 *
 *   npm run backfill:slugs           # report what is missing, change nothing
 *   npm run backfill:slugs -- --write
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
import Service from '../src/models/Service';
import { ensureSlugsForServices } from '../src/utils/slug';

dotenv.config();

const MISSING_SLUG = {
    deletedAt: null,
    $or: [{ publicSlug: { $exists: false } }, { publicSlug: null }, { publicSlug: '' }],
} as Record<string, unknown>;

async function main() {
    const write = process.argv.includes('--write');
    const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
    if (!uri) throw new Error('MONGO_URI is not set');

    await mongoose.connect(uri);
    console.log(`\nConnected. Mode: ${write ? 'WRITE' : 'dry run'}\n`);

    const missing = await Service.find(MISSING_SLUG)
        .select('_id name providerName status isActive')
        .lean();

    const active = missing.filter(s => s.status === 'ACTIVE' && s.isActive);
    const pending = missing.filter(s => !(s.status === 'ACTIVE' && s.isActive));

    const total = await Service.countDocuments({ deletedAt: null });
    const listable = await Service.countDocuments({
        deletedAt: null, status: 'ACTIVE', isActive: true,
        publicSlug: { $exists: true, $nin: [null, ''] },
    } as Record<string, unknown>);

    console.log(`services (not deleted):        ${total}`);
    console.log(`already listable in search:    ${listable}`);
    console.log(`missing a slug:                ${missing.length}`);
    console.log(`  of those, live right now:    ${active.length}  <- invisible despite being bookable`);
    console.log(`  of those, not yet approved:  ${pending.length}\n`);

    for (const s of active) {
        console.log(`  LIVE   ${s._id}  ${s.providerName ?? '?'} / ${s.name}`);
    }

    if (!write) {
        console.log(missing.length
            ? '\nDry run. Re-run with --write to assign these slugs.\n'
            : '\nNothing to do.\n');
        await mongoose.disconnect();
        return;
    }

    const assigned = await ensureSlugsForServices(missing.map(s => s._id));
    console.log(`\nAssigned ${assigned} slug(s).`);

    const stillMissing = await Service.countDocuments(MISSING_SLUG);
    console.log(`Remaining without a slug: ${stillMissing}\n`);

    await mongoose.disconnect();
}

main().catch(err => {
    console.error('\nBackfill failed:', err.message, '\n');
    process.exit(1);
});
