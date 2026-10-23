/**
 * Service sectors a business can list under.
 *
 * Teraye is for the health sector only: clinics, dental and eye clinics,
 * diagnostic centres and labs, and hospital outpatient departments. Its
 * features (card room, transfers between rooms, priority patients, card
 * numbers, calls spoken in Amharic) are built for them, and one sector is
 * what a clinic manager recognises as made for them. The list stays a list,
 * so opening another sector later is adding it back here.
 *
 * The web client keeps a matching list (src/data/categories.ts) for icons and
 * Amharic labels; add a sector to both.
 */
const SERVICE_CATEGORIES = [
    { value: 'HEALTH', icon: '🏥', label: 'Health & Clinics' },
] as const;

export type ServiceCategory = typeof SERVICE_CATEGORIES[number]['value'];

export const CATEGORY_VALUES: ServiceCategory[] = SERVICE_CATEGORIES.map(c => c.value);

export const CATEGORY_LABELS: Record<string, { icon: string; label: string }> =
    Object.fromEntries(SERVICE_CATEGORIES.map(c => [c.value, { icon: c.icon, label: c.label }]));

/**
 * What each sector calls the place a number is sent to, matching the web
 * client's callPoint: a patient goes to room 3. A desk's own label ("Window
 * 2") still wins where a clinic names it.
 */
const WINDOW = { en: 'window', am: 'መስኮት', amVerb: 'ይሂዱ' };
const ROOM = { en: 'room', am: 'ክፍል', amVerb: 'ይግቡ' };
const CALL_POINTS: Record<string, { en: string; am: string; amVerb: string }> = {
    HEALTH: ROOM,
};
export const callPoint = (category?: string | null) => (category && CALL_POINTS[category]) || WINDOW;

/** What a desk is called: its own name ("204") when the provider gave one, else its number. */
export const deskName = (labels: string[] | null | undefined, desk: number) => labels?.[desk - 1]?.trim() || String(desk);

/** A room's own name is a short label, "204" or "B2", not a description. */
export const DESK_LABEL_MAX = 8;

/**
 * One name per desk, trimmed and cut to a short label, as long as the desk
 * count. Empty when none is named, so the numbers show.
 */
export const cleanDeskLabels = (raw: unknown, count: number): string[] => {
    const list = Array.isArray(raw) ? raw : [];
    const labels = Array.from({ length: count }, (_, i) => String(list[i] ?? '').trim().slice(0, DESK_LABEL_MAX).trim());
    return labels.some(Boolean) ? labels : [];
};
