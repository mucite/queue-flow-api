/**
 * Date Helper Utilities
 * Eliminates duplicate period calculation logic across the codebase
 *
 * NOTE: For Ethiopian date/time formatting, import directly from:
 * - middleware/ethiopianDate.ts (formatEthiopianLog, toEthiopianFormat)
 */

/**
 * Get current period in YYYY-MM format
 * @returns Current period string (e.g., "2026-01")
 */
export function getCurrentPeriod(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Get last month's period in YYYY-MM format
 * @returns Last month's period string (e.g., "2025-12")
 */
export function getLastPeriod(): string {
  const now = new Date();
  const lastMonth = new Date(now);
  lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1);
  return `${lastMonth.getUTCFullYear()}-${String(lastMonth.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Get start and end dates for the current month in UTC
 * @returns Object with startOfMonth and endOfMonth Date objects
 */
export function getCurrentMonthBounds(): { startOfMonth: Date; endOfMonth: Date } {
  const now = new Date();
  const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const endOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999));
  return { startOfMonth, endOfMonth };
}
