/**
 * The one way a ticket number is written in any message: the plain 5-digit
 * number (23456). No "#", no zero padding. Matches the web app's formatTicket.
 */
export const formatTicket = (n: number | string | null | undefined): string =>
    n === null || n === undefined || n === '' ? '—' : String(n);
