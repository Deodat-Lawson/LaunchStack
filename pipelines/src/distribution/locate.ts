/**
 * Where an organisation is, from what we actually saw about it — and whether
 * that is inside the segment's territory.
 *
 * Gather used to stamp every web result with the country (and region) of the
 * search that found it, so a San Francisco startup returned by a "Baltimore,
 * US" query came back as "Baltimore, US", scored full territory points, and
 * showed that as its HQ. Here a location is only what the result's own text
 * or domain says; otherwise it is unknown, and unknown is not "in".
 */
import { countriesMentioned, countryName } from "./keyless/geo";
import type { Territory } from "./types";

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether `text` names `place` as a whole word ("Baltimore", not "Baltimoreans"). */
export function mentionsPlace(text: string, place: string): boolean {
    const p = place.trim();
    if (!p) return false;
    return new RegExp(`(^|[^\\p{L}])${escapeRegExp(p.toLowerCase())}($|[^\\p{L}])`, "u").test(
        text.toLowerCase()
    );
}

export interface SeenLocation {
    country: string | null;
    region: string | null;
}

/**
 * The location a result's own words give. The wanted territory only breaks
 * ties. Naming the wanted city or region places a company in the wanted
 * country, whatever other countries it mentions: "Baltimore, MD" says no
 * country at all, and "roasted in Baltimore, beans from Ethiopia" is not in
 * Ethiopia. Otherwise, the wanted country if named, else the first one named.
 */
export function locateFromEvidence(text: string, wanted: Territory | null): SeenLocation {
    if (wanted?.region && mentionsPlace(text, wanted.region))
        return { country: wanted.country, region: wanted.region };
    const countries = countriesMentioned(text);
    const country =
        wanted && countries.includes(wanted.country) ? wanted.country : (countries[0] ?? null);
    return { country, region: null };
}

export type TerritoryFit = "in" | "out" | "unknown";

/**
 * Is an organisation inside a territory? "out" only on positive evidence (a
 * known country or city that differs); "unknown" when we cannot tell.
 */
export function territoryFit(
    org: { country: string | null; region?: string | null; city?: string | null },
    territory: Territory
): TerritoryFit {
    if (!org.country) return "unknown";
    if (org.country !== territory.country) return "out";
    if (!territory.region) return "in";
    const places = [org.region, org.city].filter((p): p is string => Boolean(p));
    if (places.length === 0) return "unknown";
    return places.some(
        p => mentionsPlace(p, territory.region!) || mentionsPlace(territory.region!, p)
    )
        ? "in"
        : "out";
}

/** The best fit across a segment's territories: in beats unknown beats out. */
export function bestTerritoryFit(
    org: { country: string | null; region?: string | null; city?: string | null },
    territories: readonly Territory[]
): TerritoryFit {
    let best: TerritoryFit = "out";
    for (const t of territories) {
        const fit = territoryFit(org, t);
        if (fit === "in") return "in";
        if (fit === "unknown") best = "unknown";
    }
    return territories.length === 0 ? "unknown" : best;
}

/** What a listing gives to place a company by: its location fields and its own words. */
export interface Listing {
    country: string | null;
    region?: string | null;
    city?: string | null;
    name?: string | null;
    description?: string | null;
}

/**
 * Whether a company's own listing places it in a territory. Its country and
 * city decide when they say (territoryFit). When they do not, its words may:
 * gather reads a region only for the area whose search found a company, so
 * one found while searching Oslo has "Bergen" in its description and nowhere
 * else. A country or city known to be elsewhere is not overruled by words.
 */
export function listingPlacesIn(listing: Listing, territory: Territory): boolean {
    const fit = territoryFit(listing, territory);
    if (fit !== "unknown") return fit === "in";
    if (!territory.region) return false;
    const words = [listing.region, listing.city, listing.name, listing.description]
        .filter((w): w is string => Boolean(w))
        .join(" ");
    return mentionsPlace(words, territory.region);
}

/**
 * The one of several territories a company's listing places it in: the area
 * a run files it under. A city or region the listing names is closer than
 * the whole country around it, and what its fields say goes before its
 * words. Among equals, the first in the list. Null when the listing names
 * none of them.
 */
export function territoryOfListing(
    listing: Listing,
    territories: readonly Territory[]
): Territory | null {
    const fits = territories.filter(t => territoryFit(listing, t) === "in");
    return (
        fits.find(t => t.region) ??
        territories.find(t => t.region && listingPlacesIn(listing, t)) ??
        fits[0] ??
        null
    );
}

/** A two-letter code we know, upper-cased; null otherwise. */
function knownCode(token: string): string | null {
    const code = token.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) return null;
    if (code === "UK") return "GB";
    return countryName(code) !== code ? code : null;
}

/**
 * One place as people write it — "Baltimore, USA", "Amsterdam,
 * Netherlands", "NL", "Germany" — as a territory, read offline. The
 * geocoder (keyless/nominatim's geocodePlace) is what places are resolved
 * with; this is its fallback when it cannot be reached. The last part that names
 * a country is the country; the first part, when it isn't the country, is
 * the city or region. A bare city ("Austin") takes `defaultCountry` (the
 * company's own, say). Null when no country can be told.
 */
export function parsePlace(text: string, defaultCountry?: string | null): Territory | null {
    const parts = text
        .split(",")
        .map(p => p.trim())
        .filter(Boolean);
    if (parts.length === 0) return null;
    let country: string | null = null;
    let countryAt = -1;
    const home = defaultCountry?.toUpperCase() ?? null;
    for (let i = parts.length - 1; i >= 0; i--) {
        const code = knownCode(parts[i]!) ?? countriesMentioned(parts[i]!)[0] ?? null;
        if (code) {
            country = code;
            countryAt = i;
            break;
        }
    }
    country ??= home;
    if (!country) return null;
    const region = countryAt === 0 ? null : parts[0]!;
    return region ? { country, region } : { country };
}

/** Several places, one per line or separated by ";" — commas belong to a place. */
export function parsePlaces(text: string, defaultCountry?: string | null): Territory[] {
    const out: Territory[] = [];
    for (const entry of text.split(/[;\n]+/)) {
        const t = parsePlace(entry, defaultCountry);
        if (t && !out.some(o => o.country === t.country && o.region === t.region)) out.push(t);
    }
    return out;
}

/** A territory as people write it: "Baltimore, United States" or "Netherlands". */
export function placeLabel(territory: Territory): string {
    const country = countryName(territory.country);
    return territory.region ? `${territory.region}, ${country}` : country;
}
