/**
 * Date Helper Utilities
 * Eliminates duplicate period calculation logic across the codebase
 *
 * NOTE: For Ethiopian date/time formatting, import directly from:
 * - middleware/ethiopianDate.ts (formatEthiopianLog, toEthiopianFormat)
 *
 * All date operations use East Africa Time (EAT / Africa/Addis_Ababa timezone)
 */

const EAT_TIMEZONE = 'Africa/Addis_Ababa';

/**
 * Parse date to Ethiopian timezone and extract components
 * Uses Intl.DateTimeFormat to handle timezone conversion properly
 */
function parseToEATTimezone(date: Date): { year: number; month: number; day: number } {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: EAT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });

  const parts = formatter.formatToParts(date);
  return {
    year: parseInt(parts.find(p => p.type === 'year')?.value || '0', 10),
    month: parseInt(parts.find(p => p.type === 'month')?.value || '0', 10),
    day: parseInt(parts.find(p => p.type === 'day')?.value || '0', 10)
  };
}

/**
 * Get current period in YYYY-MM format (EAT timezone)
 * @returns Current period string (e.g., "2026-01")
 */
export function getCurrentPeriod(): string {
  const { year, month } = parseToEATTimezone(new Date());
  return `${year}-${String(month).padStart(2, '0')}`;
}

/**
 * Get last month's period in YYYY-MM format (EAT timezone)
 * @returns Last month's period string (e.g., "2025-12")
 */
export function getLastPeriod(): string {
  const { year, month } = parseToEATTimezone(new Date());

  // Calculate last month in EAT
  let lastYear = year;
  let lastMonth = month - 1;

  if (lastMonth === 0) {
    lastMonth = 12;
    lastYear -= 1;
  }

  return `${lastYear}-${String(lastMonth).padStart(2, '0')}`;
}

/**
 * Get start and end dates for the current month in EAT timezone
 * @returns Object with startOfMonth and endOfMonth Date objects
 */
export function getCurrentMonthBounds(): { startOfMonth: Date; endOfMonth: Date } {
  const { year, month } = parseToEATTimezone(new Date());

  // Create dates at the month boundaries in EAT
  // Using ISO string format to ensure proper timezone handling
  const startStr = `${year}-${String(month).padStart(2, '0')}-01T00:00:00+03:00`;
  const startOfMonth = new Date(startStr);

  // Get the last day of the month
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const endStr = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01T00:00:00+03:00`;
  const endOfMonth = new Date(endStr);
  // Subtract 1ms to get 23:59:59.999 of the last day
  endOfMonth.setTime(endOfMonth.getTime() - 1);

  return { startOfMonth, endOfMonth };
}
