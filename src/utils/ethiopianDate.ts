/**
 * Ethiopian date and time conversion utilities
 * Uses Kenat library for accurate Ethiopian calendar conversions
 */

import Kenat from 'kenat';

const ETHIOPIAN_TIMEZONE = 'Africa/Addis_Ababa';

/**
 * Parse date to Ethiopian timezone and extract components
 */
function parseToEthiopianTimezone(date: Date | string): {
    year: number;
    month: number;
    day: number;
} {
    const dateObj = typeof date === 'string' ? new Date(date) : date;
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: ETHIOPIAN_TIMEZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    });

    const parts = formatter.formatToParts(dateObj);
    return {
        year: parseInt(parts.find(p => p.type === 'year')?.value || '0', 10),
        month: parseInt(parts.find(p => p.type === 'month')?.value || '0', 10),
        day: parseInt(parts.find(p => p.type === 'day')?.value || '0', 10)
    };
}

/**
 * Get Ethiopian month name
 */
function getEthiopianMonthName(month: number): string {
    const monthNames: Record<number, string> = {
        1: 'Meskerem',
        2: 'Tikimt',
        3: 'Hidar',
        4: 'Tahsas',
        5: 'Tir',
        6: 'Yekatit',
        7: 'Megabit',
        8: 'Miazia',
        9: 'Ginbot',
        10: 'Sene',
        11: 'Hamle',
        12: 'Nehase',
        13: 'Pagume'
    };
    return monthNames[month] || 'Unknown';
}

/**
 * Clock time for a message, in the reader's language.
 *
 * Amharic readers get the Ethiopian clock, which starts counting at 6 AM:
 * 18:00 is "12:00 ከሌሊቱ", 07:30 is "1:30 ከቀኑ". The hour runs 1-12, never 0;
 * this used to subtract 18 from 18:00 and print "0:00". English readers get
 * the 12-hour clock they would read anywhere else, "6:00 PM". Both match what
 * the app shows (formatEthiopianTimeWithPeriod on the frontend).
 */
function formatClockTime(hour: number, minute: number, lang: 'am' | 'en'): string {
    const mm = String(minute).padStart(2, '0');
    if (lang === 'am') {
        const ethHour = (hour + 18) % 24; // 06:00 is hour 0 of the Ethiopian day
        const period = ethHour < 12 ? 'ከቀኑ' : 'ከሌሊቱ';
        return `${ethHour % 12 || 12}:${mm} ${period}`;
    }
    return `${hour % 12 || 12}:${mm} ${hour < 12 ? 'AM' : 'PM'}`;
}

/**
 * Format Ethiopian date for SMS (English)
 * Handles UTC timestamps by converting to Ethiopian timezone first
 */
export function formatEthiopianDateForSMS(gregorianDate: Date | string): string {
    // Parse date in Ethiopian timezone to get correct date
    const { year, month, day } = parseToEthiopianTimezone(gregorianDate);

    // Create a date object from the Ethiopian timezone components
    const dateInEthiopianTz = new Date(year, month - 1, day, 12, 0, 0);

    // Use Kenat for accurate Ethiopian calendar conversion
    const kenat = new Kenat(dateInEthiopianTz);
    const ethDate = kenat.getEthiopian();
    const monthName = getEthiopianMonthName(ethDate.month);

    return `${monthName} ${ethDate.day}, ${ethDate.year}`;
}

/**
 * Format a time for a message (from HH:MM, 24-hour, Addis Ababa time)
 */
export function formatEthiopianTimeForSMS(timeString: string, lang: 'am' | 'en' = 'en'): string {
    const [hourStr, minuteStr] = timeString.split(':');
    // Intl can render midnight as "24" with hour12: false.
    const hour = parseInt(hourStr, 10) % 24;
    const minute = parseInt(minuteStr, 10);
    return formatClockTime(hour, minute, lang);
}
