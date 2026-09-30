/**
 * Service sectors a business can list under.
 *
 * Broad sectors rather than specific offices: a provider should find their
 * place in one glance, and a customer browsing in Addis thinks "I need a
 * clinic" or "I need the bank", not "Civil Registration". Ordered by how much
 * queueing each sector sees in Ethiopia, which is also the order the booking
 * page shows them in.
 *
 * The web client keeps a matching list (src/data/categories.ts) for icons and
 * Amharic labels; add a sector to both.
 */
const SERVICE_CATEGORIES = [
    { value: 'HEALTH', icon: '🏥', label: 'Health & Clinics' },
    { value: 'GOVERNMENT', icon: '🏛️', label: 'Government Offices' },
    { value: 'BANKING', icon: '🏦', label: 'Banking & Finance' },
    { value: 'TELECOM_UTILITIES', icon: '📱', label: 'Telecom & Utilities' },
    { value: 'TRANSPORT', icon: '🚗', label: 'Transport & Vehicles' },
    { value: 'BEAUTY', icon: '💇', label: 'Beauty & Personal Care' },
    { value: 'EDUCATION', icon: '🎓', label: 'Education' },
    { value: 'LEGAL', icon: '⚖️', label: 'Legal & Notary' },
    { value: 'EMBASSY', icon: '🌍', label: 'Embassies & Visas' },
    { value: 'OTHER', icon: '📦', label: 'Other Services' },
] as const;

export type ServiceCategory = typeof SERVICE_CATEGORIES[number]['value'];

export const CATEGORY_VALUES: ServiceCategory[] = SERVICE_CATEGORIES.map(c => c.value);

export const CATEGORY_LABELS: Record<string, { icon: string; label: string }> =
    Object.fromEntries(SERVICE_CATEGORIES.map(c => [c.value, { icon: c.icon, label: c.label }]));

/**
 * What each sector calls the place a number is sent to, matching the web
 * client's callPoint: a patient goes to room 3, a salon client to chair 3,
 * a student to office 3, everyone else to window 3.
 */
const WINDOW = { en: 'window', am: 'መስኮት', amVerb: 'ይሂዱ' };
const ROOM = { en: 'room', am: 'ክፍል', amVerb: 'ይግቡ' };
const CHAIR = { en: 'chair', am: 'ወንበር', amVerb: 'ይሂዱ' };
const OFFICE = { en: 'office', am: 'ቢሮ', amVerb: 'ይግቡ' };
const CALL_POINTS: Record<string, { en: string; am: string; amVerb: string }> = {
    HEALTH: ROOM, BEAUTY: CHAIR, EDUCATION: OFFICE, LEGAL: OFFICE,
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
