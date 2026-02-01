/**
 * Phone number normalization utilities
 * Shared across authentication controllers
 */

/**
 * Remove all non-digit characters from phone number
 */
export const normalizePhone = (value: unknown): string =>
    String(value || '').replace(/\D/g, '');

/**
 * Normalize Ethiopian phone numbers to consistent format (0XXXXXXXXX)
 * Handles:
 * - 251XXXXXXXXX -> 0XXXXXXXXX
 * - 9XXXXXXXX -> 09XXXXXXXX
 * - 7XXXXXXXX -> 07XXXXXXXX
 */
export const normalizeEthiopianPhone = (value: unknown): string => {
    const digits = normalizePhone(value);
    if (digits.length === 12 && digits.startsWith('251')) {
        return `0${digits.slice(3)}`;
    }
    if (digits.length === 9 && (digits.startsWith('9') || digits.startsWith('7'))) {
        return `0${digits}`;
    }
    return digits;
};

/**
 * Build flexible regex for phone number matching (handles spacing/formatting variations)
 */
export const buildFlexibleRegex = (digits: string): RegExp | null => {
    if (!digits) return null;
    const spaced = digits.split('').join('\\D*');
    return new RegExp(`^\\D*${spaced}\\D*$`);
};

/**
 * Generate multiple phone number format candidates for flexible matching
 * Returns: ['0XXXXXXXXX', '251XXXXXXXXX', etc.]
 */
export const buildPhoneCandidates = (normalized: string): string[] => {
    const candidates = new Set<string>();
    if (!normalized) return [];

    candidates.add(normalized);

    // Add 251 prefix variant
    if (normalized.startsWith('0') && normalized.length === 10) {
        candidates.add(`251${normalized.slice(1)}`);
    }

    // Add 0 prefix variant
    if (normalized.startsWith('251') && normalized.length === 12) {
        candidates.add(`0${normalized.slice(3)}`);
    }

    // Add 0 prefix for 9-digit numbers
    if (normalized.length === 9 && (normalized.startsWith('9') || normalized.startsWith('7'))) {
        candidates.add(`0${normalized}`);
    }

    return Array.from(candidates);
};