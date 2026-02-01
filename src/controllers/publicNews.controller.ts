import { Request, Response } from 'express';
import https from 'https';
import http from 'http';
import zlib from 'zlib';
import { XMLParser } from 'fast-xml-parser';

const FEED_URL = process.env.PUBLIC_NEWS_FEED_URL || 'https://capitalethiopia.com/feed/';
const CACHE_TTL_MS = 5 * 60 * 1000;

let cachedItems: string[] = [];
let cachedAt = 0;
let isRefreshing = false;

const fetchFeed = async (url: string, redirectsLeft = 3): Promise<string> => {
    return new Promise<string>((resolve, reject) => {
        const client = url.startsWith('https') ? https : http;
        const req = client.get(url, {
            headers: {
                'User-Agent': 'QueueBoard/1.0 (+https://example.local)',
                Accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.8'
            }
        }, async (res) => {
            const status = res.statusCode || 0;
            const location = res.headers.location;

            // Handle redirects
            if ([301, 302, 307, 308].includes(status) && location && redirectsLeft > 0) {
                const nextUrl = location.startsWith('http') ? location : new URL(location, url).toString();
                res.resume();
                try {
                    const result = await fetchFeed(nextUrl, redirectsLeft - 1);
                    resolve(result);
                } catch (error) {
                    reject(error);
                }
                return;
            }

            // Handle errors
            if (status >= 400) {
                reject(new Error(`Feed request failed: ${status}`));
                return;
            }

            // Handle response
            const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
            const stream = encoding.includes('gzip') ? res.pipe(zlib.createGunzip()) : res;
            const chunks: Buffer[] = [];
            stream.on('data', chunk => chunks.push(Buffer.from(chunk)));
            stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
            stream.on('error', reject);
        });
        req.on('error', reject);
    });
};

const extractTitles = (xml: string) => {
    const parser = new XMLParser({
        ignoreAttributes: true,
        trimValues: true
    });
    const data = parser.parse(xml) as any;
    const channelItems = data?.rss?.channel?.item || data?.channel?.item;
    if (Array.isArray(channelItems)) {
        return channelItems.map(item => String(item?.title || '').trim()).filter(Boolean);
    }
    if (channelItems?.title) {
        return [String(channelItems.title).trim()].filter(Boolean);
    }
    const entries = data?.feed?.entry;
    if (Array.isArray(entries)) {
        return entries.map((entry: any) => {
            if (typeof entry?.title === 'string') return entry.title.trim();
            return String(entry?.title?.['#text'] || '').trim();
        }).filter(Boolean);
    }
    return [];
};

const refreshCache = async () => {
    if (isRefreshing) return;
    isRefreshing = true;
    try {
        const xml = await fetchFeed(FEED_URL);
        const items = extractTitles(xml);
        cachedItems = items.slice(0, 12);
        cachedAt = Date.now();
    } catch (error) {
        console.error('Failed to refresh news cache:', error);
    } finally {
        isRefreshing = false;
    }
};

export const getPublicNews = async (_req: Request, res: Response) => {
    try {
        const now = Date.now();
        const isCacheExpired = now - cachedAt >= CACHE_TTL_MS;

        // If cache is expired but we have cached items, return them and refresh in background
        if (cachedItems.length > 0 && isCacheExpired) {
            refreshCache(); // Don't await - refresh in background
            return res.json({ source: FEED_URL, items: cachedItems, cachedAt });
        }

        // If cache is fresh, return it
        if (cachedItems.length > 0 && !isCacheExpired) {
            return res.json({ source: FEED_URL, items: cachedItems, cachedAt });
        }

        // If no cache exists yet, fetch synchronously
        const xml = await fetchFeed(FEED_URL);
        const items = extractTitles(xml);
        cachedItems = items.slice(0, 12);
        cachedAt = now;
        return res.json({ source: FEED_URL, items: cachedItems, cachedAt });
    } catch (error: any) {
        return res.status(200).json({ source: FEED_URL, items: cachedItems, cachedAt, error: 'Failed to fetch news' });
    }
};
