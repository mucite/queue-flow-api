import { Request, Response, NextFunction } from 'express';
import Kenat from 'kenat';

/**
 * Ethiopian Date Middleware
 *
 * Automatically transforms all Date objects in JSON responses to include:
 * - Original ISO timestamp
 * - Ethiopian calendar date
 * - Ethiopian timezone display
 *
 * This ensures consistent datetime formatting across the entire API
 * without requiring manual conversion in each controller.
 */

interface EthiopianDateFormat {
    iso: string;
    ethiopian: {
        date: string;
        time: string;
        full: string;
    };
}

/**
 * Convert a Date object to Ethiopian format
 */
export function toEthiopianFormat(date: Date): EthiopianDateFormat {
    // Get Ethiopian timezone Gregorian representation
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });

    const gregorianEthTime = formatter.format(date);

    // Convert to Ethiopian calendar
    const parts = formatter.formatToParts(date);
    const year = parseInt(parts.find(p => p.type === 'year')?.value || '0', 10);
    const month = parseInt(parts.find(p => p.type === 'month')?.value || '0', 10);
    const day = parseInt(parts.find(p => p.type === 'day')?.value || '0', 10);

    const kenatDate = new Kenat(new Date(year, month - 1, day));
    const ethiopianDate = kenatDate.format({ lang: 'english', showWeekday: false });

    // Extract time portion
    const timeFormatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Africa/Addis_Ababa',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });
    const ethiopianTime = timeFormatter.format(date);

    return {
        iso: date.toISOString(),
        ethiopian: {
            date: ethiopianDate,
            time: ethiopianTime,
            full: `${ethiopianDate} ${ethiopianTime}`
        }
    };
}

/**
 * Recursively transform Date objects in a value
 */
function transformDates(value: any, depth = 0): any {
    // Prevent infinite recursion
    if (depth > 50) return value;

    if (value === null || value === undefined) {
        return value;
    }

    // Transform Date objects
    if (value instanceof Date) {
        return toEthiopianFormat(value);
    }

    // Handle arrays
    if (Array.isArray(value)) {
        return value.map(item => transformDates(item, depth + 1));
    }

    // Handle plain objects
    if (typeof value === 'object' && value.constructor === Object) {
        const transformed: any = {};
        for (const [key, val] of Object.entries(value)) {
            transformed[key] = transformDates(val, depth + 1);
        }
        return transformed;
    }

    // Return primitives as-is
    return value;
}

/**
 * Middleware to transform all dates in JSON responses to Ethiopian format
 */
export const ethiopianDateMiddleware = (req: Request, res: Response, next: NextFunction) => {
    // Store original json method
    const originalJson = res.json.bind(res);

    // Override json method
    res.json = function (body: any): Response {
        // Transform all dates in the response body
        const transformed = transformDates(body);

        // Call original json with transformed data
        return originalJson(transformed);
    };

    next();
};

/**
 * Format date for console logging
 * Reuses toEthiopianFormat to avoid duplication
 */
export function formatEthiopianLog(date: Date = new Date()): string {
    const formatted = toEthiopianFormat(date);

    // Get Gregorian time in Ethiopian timezone
    const gregorianFormatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });
    const gregorianTime = gregorianFormatter.format(date);

    return `${gregorianTime} [Ethiopian: ${formatted.ethiopian.full}]`;
}