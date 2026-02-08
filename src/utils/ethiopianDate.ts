/**
 * Ethiopian date and time conversion utilities
 * Uses Kenat library for accurate Ethiopian calendar conversions
 */

import Kenat from 'kenat';

export interface EthiopianDate {
    year: number;
    month: number;
    day: number;
    monthName: string;
}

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
 * Convert Gregorian date to Ethiopian date using Kenat
 */
export function gregorianToEthiopian(gregorianDate: Date): EthiopianDate {
    const kenat = new Kenat(gregorianDate);
    const ethDate = kenat.getEthiopian();
    const monthName = kenat.format({ lang: 'english' }).split(' ')[1]; // Extract month name

    return {
        year: ethDate.year,
        month: ethDate.month,
        day: ethDate.day,
        monthName: monthName
    };
}

/**
 * Get Ethiopian month name
 */
export function getEthiopianMonthName(month: number): string {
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
 * Convert 24-hour time to Ethiopian time format
 * Ethiopian time: Day starts at 6 AM (0:00), ends at 5:59 AM next day (23:59)
 */
export function standardToEthiopianTime(hour: number, minute: number): string {
    let ethHour: number;
    let period: string;

    if (hour >= 0 && hour < 6) {
        // 12 AM - 5:59 AM = Night (6:00-11:59 night)
        ethHour = hour + 6;
        period = 'night';
    } else if (hour >= 6 && hour < 12) {
        // 6 AM - 11:59 AM = Morning (0:00-5:59 morning)
        ethHour = hour - 6;
        period = 'morning';
    } else if (hour >= 12 && hour < 18) {
        // 12 PM - 5:59 PM = Afternoon (6:00-11:59 afternoon)
        ethHour = hour - 6;
        period = 'afternoon';
    } else {
        // 6 PM - 11:59 PM = Night (0:00-5:59 night)
        ethHour = hour - 18;
        period = 'night';
    }

    const ethMinute = String(minute).padStart(2, '0');
    return `${ethHour}:${ethMinute} ${period}`;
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
 * Format Ethiopian time for SMS (from HH:MM 24-hour format)
 */
export function formatEthiopianTimeForSMS(timeString: string): string {
    const [hourStr, minuteStr] = timeString.split(':');
    const hour = parseInt(hourStr, 10);
    const minute = parseInt(minuteStr, 10);
    return standardToEthiopianTime(hour, minute);
}
