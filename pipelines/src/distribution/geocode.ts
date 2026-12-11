/**
 * Places as people write them, resolved by OpenStreetMap's geocoder
 * (Nominatim) instead of any list of codes. Used when a segment is created
 * and to read the company's headquarters.
 */
import { NOMINATIM_URL } from "./keyless/nominatim";
import { KEYLESS_USER_AGENT } from "./keyless/osm";

interface GeocodeHit {
    category?: string;
    addresstype?: string;
    /** The place's own name ("Jurong Island"). */
    name?: string;
    address?: Record<string, string> | null;
}

/** Address parts that name a place a segment can target, most specific first. */
const PLACE_PARTS = ["city", "town", "village", "municipality", "county", "state"] as const;

/**
 * The kinds of hit a segment can look in: a country, a state or region, a
 * county or district, a city, town or village, a part of a city, or an
 * island (Jurong Island, Long Island). Anything
 * else the geocoder matches by name (an office, a school, a shop, a club, a
 * road, a building, a hamlet or "community") is not where to look: "fda"
 * once became Tchien, Liberia, because a community there is called FDA.
 */
const TARGETABLE = new Set([
    "country",
    "state",
    "region",
    "province",
    "state_district",
    "county",
    "district",
    "municipality",
    "city",
    "town",
    "village",
    "city_district",
    "borough",
    "suburb",
    "island",
]);

/** Hits from the place and administrative-boundary layers; never a POI's own category. */
const PLACE_CATEGORIES = new Set(["place", "boundary"]);

/** How many hits to read: a place is used even when a same-named office outranks it. */
const HITS = 5;

function isTargetable(hit: GeocodeHit): boolean {
    if (!hit.addresstype || !TARGETABLE.has(hit.addresstype)) return false;
    return !hit.category || PLACE_CATEGORIES.has(hit.category);
}

export type GeocodedPlace = { country: string; region?: string };

/**
 * What the geocoder said about a place: where it is, that it knows no such
 * place (nothing, or nothing a segment can look in), or nothing at all
 * because it could not be reached. Only the last is a reason to read the
 * text offline instead.
 */
export type PlaceLookup =
    | { status: "found"; place: GeocodedPlace }
    | { status: "not-found" }
    | { status: "unreachable" };

export interface GeocodeOptions {
    homeCountry?: string | null;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    url?: string;
}

/**
 * A place as people write it ("Baltimore, MD", "Wilmington, DE", "Amsterdam")
 * as a territory, from OpenStreetMap's geocoder rather than from any list of
 * codes: its answer says the country, and the city (or county, or state)
 * when the text named one. `homeCountry` breaks ties for a bare city name.
 * A hit that is not a place a segment can target (an office, a building, a
 * road) counts as not found.
 */
export async function lookUpPlace(
    text: string,
    options: GeocodeOptions = {}
): Promise<PlaceLookup> {
    const q = text.trim();
    if (!q) return { status: "not-found" };
    const fetchImpl = options.fetchImpl ?? fetch;
    const ask = async (countrycodes?: string): Promise<GeocodeHit | null> => {
        const params = new URLSearchParams({
            q,
            format: "jsonv2",
            addressdetails: "1",
            limit: String(HITS),
        });
        if (countrycodes) params.set("countrycodes", countrycodes);
        const response = await fetchImpl(`${options.url ?? NOMINATIM_URL}?${params.toString()}`, {
            headers: { "User-Agent": KEYLESS_USER_AGENT, Accept: "application/json" },
            signal: options.signal,
        });
        if (!response.ok) throw new Error(`Nominatim ${response.status} for ${q}`);
        const hits = (await response.json()) as unknown;
        if (!Array.isArray(hits)) throw new Error(`Nominatim answered ${typeof hits} for ${q}`);
        return (hits as GeocodeHit[]).find(isTargetable) ?? null;
    };
    try {
        // A bare city in the company's own country first ("Austin" from a US
        // company), then anywhere ("Austin, Texas", "Hamburg, Germany").
        const home = options.homeCountry?.toLowerCase();
        const hit = (!q.includes(",") && home ? await ask(home) : null) ?? (await ask());
        const code = hit?.address?.country_code?.toUpperCase();
        if (!hit || !code) return { status: "not-found" };
        if (hit.addresstype === "country") return { status: "found", place: { country: code } };
        const address = hit.address ?? {};
        // The area is the one the hit is: its own address part ("province":
        // the province's name), else its name (an island, a district named in
        // no part), else the nearest place above it.
        const region =
            address[hit.addresstype ?? ""] ??
            hit.name ??
            PLACE_PARTS.map(p => address[p]).find(Boolean);
        return {
            status: "found",
            place: region ? { country: code, region } : { country: code },
        };
    } catch (error) {
        console.warn(`[distribution] could not geocode "${q}":`, error);
        return { status: "unreachable" };
    }
}

/**
 * `lookUpPlace` for a caller that only wants the place: null when the
 * geocoder knows no such place or cannot be reached (read it offline then).
 */
export async function geocodePlace(
    text: string,
    options: GeocodeOptions = {}
): Promise<GeocodedPlace | null> {
    const found = await lookUpPlace(text, options);
    return found.status === "found" ? found.place : null;
}
