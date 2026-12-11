/**
 * "Worldwide" as a place. A segment whose Where says it looks anywhere: it is
 * stored with no territory, and the planner picks the countries where its
 * buyers are. One list for the segment routes, the service and the Growth
 * harness, in both languages people type it in.
 */
const WORLDWIDE_WORDS = new Set(["worldwide", "anywhere", "global", "全球", "全世界"]);

/** Whether one place, as typed, means anywhere in the world (any case). */
export function isWorldwidePlace(place: string): boolean {
    return WORLDWIDE_WORDS.has(place.trim().toLowerCase());
}

/** Whether a segment's places ask for worldwide: one such entry is enough, whatever else is named. */
export function wantsWorldwide(places: readonly string[]): boolean {
    return places.some(isWorldwidePlace);
}
