import type { Types } from 'mongoose';
import Service from '../models/Service.js';

/*
 * Public slugs for services.
 *
 * A service is only findable on the open web once it has one: the public
 * directory, the sitemap and the embeddable widget all require a non-empty
 * publicSlug, so a service without one is bookable but invisible to search.
 *
 * This used to live in provider.controller.ts, where the two creation paths
 * could reach it and nothing else could. Activation could not, which is how
 * approved services ended up live and unlisted.
 */

export const normalizeSlug = (value: string): string => value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '')
    .substring(0, 40);

export const buildUniqueSlug = async (base: string): Promise<string> => {
    const seed = normalizeSlug(base) || 'service';
    for (let i = 0; i < 10; i += 1) {
        const suffix = Math.random().toString(36).slice(2, 6);
        const candidate = `${seed}-${suffix}`;
        const exists = await Service.exists({ publicSlug: candidate });
        if (!exists) return candidate;
    }
    return `${seed}-${Date.now().toString(36).slice(-4)}`;
};

/**
 * Give every service in `ids` a slug if it does not already have one.
 *
 * Safe to call on services that already have slugs: an existing slug is never
 * regenerated, because the URL is already published and changing it would
 * break links and lose whatever ranking it has earned.
 *
 * Returns how many were assigned, so callers can log it.
 */
export const ensureSlugsForServices = async (ids: (Types.ObjectId | string)[]): Promise<number> => {
    if (ids.length === 0) return 0;

    const needsSlug = await Service.find({
        _id: { $in: ids },
        $or: [{ publicSlug: { $exists: false } }, { publicSlug: null }, { publicSlug: '' }],
    } as Record<string, unknown>).select('_id name providerName').lean();

    if (needsSlug.length === 0) return 0;

    // Sequential, not Promise.all: buildUniqueSlug checks the collection for a
    // collision, and two concurrent calls can both be told the same candidate
    // is free. The counts here are small and this runs on approval, not on a
    // request path a person is waiting behind.
    const ops: Parameters<typeof Service.bulkWrite>[0] = [];
    for (const service of needsSlug) {
        const slug = await buildUniqueSlug(`${service.providerName || 'provider'}-${service.name}`);
        ops.push({ updateOne: { filter: { _id: service._id }, update: { $set: { publicSlug: slug } } } });
    }

    await Service.bulkWrite(ops);
    return ops.length;
};
