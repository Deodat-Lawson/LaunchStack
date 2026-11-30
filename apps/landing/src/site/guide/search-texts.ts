/**
 * Each section's search text (guideSearchText), by section id. The guide's
 * search (./GuideNav.tsx) loads this module the first time someone reaches
 * for the search field, as a chunk of its own: the guide's whole text stays
 * out of every page's HTML and is downloaded once, then cached.
 */
import { GUIDES, guideSearchText } from "./content";

export const SEARCH_TEXTS: Record<string, string> = Object.fromEntries(
    GUIDES.map(guide => [guide.id, guideSearchText(guide)])
);
