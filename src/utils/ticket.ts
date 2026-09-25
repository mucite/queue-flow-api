/**
 * The one way a ticket number is written in any message: the plain number
 * (12). No "#", no zero padding. Matches the web app's formatTicket.
 */
export const formatTicket = (n: number | string | null | undefined): string =>
    n === null || n === undefined || n === '' ? '—' : String(n);
