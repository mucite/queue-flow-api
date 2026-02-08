import { Request } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

// ES module equivalent of __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load translation files
const translations: Record<string, any> = {
    en: JSON.parse(fs.readFileSync(path.join(__dirname, '../locales/en.json'), 'utf-8')),
    am: JSON.parse(fs.readFileSync(path.join(__dirname, '../locales/am.json'), 'utf-8'))
};

/**
 * Get language from request headers
 * Checks Accept-Language header or falls back to 'en'
 */
export function getLanguage(req: Request): string {
    const acceptLanguage = req.headers['accept-language'];

    if (!acceptLanguage) {
        return 'en';
    }

    // Parse Accept-Language header (e.g., "am,en-US;q=0.9,en;q=0.8")
    const languages = acceptLanguage
        .split(',')
        .map(lang => {
            const [locale, q = 'q=1'] = lang.trim().split(';');
            const quality = parseFloat(q.split('=')[1] || '1');
            return { locale: locale.split('-')[0], quality };
        })
        .sort((a, b) => b.quality - a.quality);

    // Find first supported language
    const supportedLang = languages.find(lang => lang.locale === 'am' || lang.locale === 'en');
    return supportedLang?.locale || 'en';
}

/**
 * Translate a key with variable interpolation
 * @param req - Express request (to detect language)
 * @param key - Translation key (e.g., 'subscription.cannotChangePriceActive')
 * @param variables - Variables to interpolate (e.g., { amount: 1500, expiryDate: '2026-03-09' })
 */
export function t(req: Request, key: string, variables: Record<string, any> = {}): string {
    const lang = getLanguage(req);

    // Navigate to nested key (e.g., 'subscription.cannotChangePriceActive')
    const keys = key.split('.');
    let translation = translations[lang];

    for (const k of keys) {
        if (translation && typeof translation === 'object') {
            translation = translation[k];
        } else {
            // Fallback to English if key not found
            translation = translations['en'];
            for (const fallbackKey of keys) {
                if (translation && typeof translation === 'object') {
                    translation = translation[fallbackKey];
                }
            }
            break;
        }
    }

    // If still not found, return key itself
    if (typeof translation !== 'string') {
        return key;
    }

    // Interpolate variables (replace {{variable}} with actual values)
    let result = translation;
    for (const [varName, varValue] of Object.entries(variables)) {
        const placeholder = new RegExp(`\\{\\{${varName}\\}\\}`, 'g');
        result = result.replace(placeholder, String(varValue));
    }

    return result;
}

/**
 * Translate without Express request (for background jobs, cron, etc.)
 * @param lang - Language code ('en' or 'am')
 * @param key - Translation key
 * @param variables - Variables to interpolate
 */
export function translate(lang: string, key: string, variables: Record<string, any> = {}): string {
    const keys = key.split('.');
    let translation = translations[lang] || translations['en'];

    for (const k of keys) {
        if (translation && typeof translation === 'object') {
            translation = translation[k];
        } else {
            break;
        }
    }

    if (typeof translation !== 'string') {
        return key;
    }

    let result = translation;
    for (const [varName, varValue] of Object.entries(variables)) {
        const placeholder = new RegExp(`\\{\\{${varName}\\}\\}`, 'g');
        result = result.replace(placeholder, String(varValue));
    }

    return result;
}
