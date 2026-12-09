/**
 * The geocoder answers with places a segment can look in, says when it knows
 * no such place, and says apart from that when it could not be asked. The
 * network is stubbed: `FDA_HITS` is Nominatim's real answer for "fda"
 * (format=jsonv2, addressdetails=1, limit=5), fetched once on 2026-11-29 —
 * a community in Liberia, government offices, a university building and a
 * club, none of them somewhere to look for companies.
 */
import { describe, expect, it, vi } from "vitest";

import { geocodePlace, lookUpPlace } from "./geocode";

const FDA_HITS = [
    {
        place_id: 299814901,
        licence: "Data © OpenStreetMap contributors, ODbL 1.0. http://osm.org/copyright",
        osm_type: "relation",
        osm_id: 7685394,
        lat: "6.0819017",
        lon: "-8.1441751",
        category: "boundary",
        type: "administrative",
        place_rank: 20,
        importance: 0.13337833447775996,
        addresstype: "community",
        name: "FDA",
        display_name: "FDA, Zone 6, Tchien, Grand Gedeh County, Liberia",
        address: {
            community: "FDA",
            zone: "Zone 6",
            county: "Tchien",
            state: "Grand Gedeh County",
            "ISO3166-2-lvl4": "LR-GG",
            country: "Liberia",
            country_code: "lr",
        },
        boundingbox: ["6.0799571", "6.0838622", "-8.1483055", "-8.1399617"],
    },
    {
        place_id: 239874882,
        licence: "Data © OpenStreetMap contributors, ODbL 1.0. http://osm.org/copyright",
        osm_type: "node",
        osm_id: 5353766522,
        lat: "19.7577489",
        lon: "96.1041657",
        category: "office",
        type: "government",
        place_rank: 30,
        importance: 6.517357137402941e-5,
        addresstype: "office",
        name: "FDA",
        display_name:
            "FDA, ပြည်ကြီးဇေယျလမ်း, ဇေယျသိဒ္ဓိရပ်ကွက်, နေပြည်တော်, ဇမ္ဗူသီရိမြို့နယ်, ပျဉ်းမနားခရိုင်, နေပြည်တော် ပြည်ထောင်စုနယ်မြေ, 15011, မြန်မာ",
        address: {
            office: "FDA",
            road: "ပြည်ကြီးဇေယျလမ်း",
            quarter: "ဇေယျသိဒ္ဓိရပ်ကွက်",
            city: "နေပြည်တော်",
            municipality: "ဇမ္ဗူသီရိမြို့နယ်",
            county: "ပျဉ်းမနားခရိုင်",
            state: "နေပြည်တော် ပြည်ထောင်စုနယ်မြေ",
            "ISO3166-2-lvl4": "MM-18",
            postcode: "15011",
            country: "မြန်မာ",
            country_code: "mm",
        },
        boundingbox: ["19.7576989", "19.7577989", "96.1041157", "96.1042157"],
    },
    {
        place_id: 14697227,
        licence: "Data © OpenStreetMap contributors, ODbL 1.0. http://osm.org/copyright",
        osm_type: "way",
        osm_id: 404593993,
        lat: "-9.5573793",
        lon: "-35.7793570",
        category: "amenity",
        type: "university",
        place_rank: 30,
        importance: 6.373617151136062e-5,
        addresstype: "amenity",
        name: "FDA",
        display_name:
            "FDA, Rua UFAL Três, Cidade Universitária, Maceió, Alagoas, Região Nordeste, 57072-900, Brasil",
        address: {
            amenity: "FDA",
            road: "Rua UFAL Três",
            suburb: "Cidade Universitária",
            city_district: "Maceió",
            city: "Maceió",
            state: "Alagoas",
            "ISO3166-2-lvl4": "BR-AL",
            region: "Região Nordeste",
            postcode: "57072-900",
            country: "Brasil",
            country_code: "br",
        },
        boundingbox: ["-9.5577174", "-9.5569110", "-35.7796391", "-35.7791424"],
    },
    {
        place_id: 418862398,
        licence: "Data © OpenStreetMap contributors, ODbL 1.0. http://osm.org/copyright",
        osm_type: "node",
        osm_id: 13883272884,
        lat: "20.1618448",
        lon: "94.9930288",
        category: "office",
        type: "government",
        place_rank: 30,
        importance: 4.1831845578652894e-5,
        addresstype: "office",
        name: "FDA",
        display_name:
            "FDA, Nat Mauk Road, အောင်ရတနာရပ်ကွက်, မကွေး, မကွေးခရိုင်, မကွေးတိုင်းဒေသကြီး, 04011, မြန်မာ",
        address: {
            office: "FDA",
            road: "Nat Mauk Road",
            quarter: "အောင်ရတနာရပ်ကွက်",
            city: "မကွေး",
            municipality: "မကွေး",
            county: "မကွေးခရိုင်",
            state: "မကွေးတိုင်းဒေသကြီး",
            "ISO3166-2-lvl4": "MM-03",
            postcode: "04011",
            country: "မြန်မာ",
            country_code: "mm",
        },
        boundingbox: ["20.1617948", "20.1618948", "94.9929788", "94.9930788"],
    },
    {
        place_id: 316906011,
        licence: "Data © OpenStreetMap contributors, ODbL 1.0. http://osm.org/copyright",
        osm_type: "node",
        osm_id: 11345133718,
        lat: "33.4523790",
        lon: "-117.0914287",
        category: "club",
        type: "yes",
        place_rank: 30,
        importance: 3.750133516437045e-5,
        addresstype: "club",
        name: "FDA (Future Doctors of America);Opioid Overdose Safety and Prevention",
        display_name:
            "FDA (Future Doctors of America);Opioid Overdose Safety and Prevention, Deer Hollow Way, Temecula, Riverside County, California, 92592, United States",
        address: {
            club: "FDA (Future Doctors of America);Opioid Overdose Safety and Prevention",
            road: "Deer Hollow Way",
            city: "Temecula",
            county: "Riverside County",
            state: "California",
            "ISO3166-2-lvl4": "US-CA",
            postcode: "92592",
            country: "United States",
            country_code: "us",
        },
        boundingbox: ["33.4523290", "33.4524290", "-117.0914787", "-117.0913787"],
    },
] as const;

const urlOf = (input: RequestInfo | URL): string =>
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

/** Answers every request with `hits`, recording what was asked. */
function nominatim(hits: unknown) {
    const asked: URLSearchParams[] = [];
    const fetchImpl: typeof fetch = async input => {
        asked.push(new URL(urlOf(input)).searchParams);
        return new Response(JSON.stringify(hits));
    };
    return { asked, fetchImpl };
}

const quiet = () => vi.spyOn(console, "warn").mockImplementation(() => undefined);

describe("lookUpPlace", () => {
    it("finds nowhere in an answer of offices, buildings and a community (the “fda” answer)", async () => {
        const { asked, fetchImpl } = nominatim(FDA_HITS);
        await expect(lookUpPlace("fda", { fetchImpl })).resolves.toEqual({
            status: "not-found",
        });
        // Asked once, for several hits, with the module's own User-Agent.
        expect(asked).toHaveLength(1);
        expect(asked[0]!.get("q")).toBe("fda");
        expect(asked[0]!.get("limit")).toBe("5");
        expect(await geocodePlace("fda", { fetchImpl })).toBeNull();
    });

    it("tries the company's own country first, then anywhere, and finds nowhere in either", async () => {
        const { asked, fetchImpl } = nominatim(FDA_HITS);
        await expect(lookUpPlace("fda", { homeCountry: "US", fetchImpl })).resolves.toEqual({
            status: "not-found",
        });
        expect(asked.map(p => p.get("countrycodes"))).toEqual(["us", null]);
    });

    it("uses a place even when a same-named office ranks above it", async () => {
        const town = {
            category: "place",
            type: "town",
            addresstype: "town",
            name: "Delft",
            address: { town: "Delft", state: "South Holland", country_code: "nl" },
        };
        const { fetchImpl } = nominatim([FDA_HITS[1], town]);
        await expect(lookUpPlace("Delft", { fetchImpl })).resolves.toEqual({
            status: "found",
            place: { country: "NL", region: "Delft" },
        });
    });

    it("accepts countries, states, counties and cities from the boundary layer too", async () => {
        const cases: Array<[object, object]> = [
            [
                {
                    category: "boundary",
                    type: "administrative",
                    addresstype: "country",
                    address: { country_code: "nl" },
                },
                { country: "NL" },
            ],
            [
                {
                    category: "boundary",
                    type: "administrative",
                    addresstype: "state",
                    address: { state: "Texas", country_code: "us" },
                },
                { country: "US", region: "Texas" },
            ],
            [
                {
                    category: "boundary",
                    type: "administrative",
                    addresstype: "county",
                    address: { county: "Kent", state: "England", country_code: "gb" },
                },
                { country: "GB", region: "Kent" },
            ],
            [
                {
                    category: "place",
                    type: "city",
                    addresstype: "city",
                    address: { city: "Baltimore", state: "Maryland", country_code: "us" },
                },
                { country: "US", region: "Baltimore" },
            ],
        ];
        for (const [hit, place] of cases) {
            const { fetchImpl } = nominatim([hit]);
            await expect(lookUpPlace("somewhere", { fetchImpl })).resolves.toEqual({
                status: "found",
                place,
            });
        }
    });

    it("accepts an island as its own area", async () => {
        const island = {
            category: "place",
            type: "island",
            addresstype: "island",
            name: "Jurong Island",
            address: { island: "Jurong Island", country: "Singapore", country_code: "sg" },
        };
        const { fetchImpl } = nominatim([island]);
        await expect(lookUpPlace("Jurong Island", { fetchImpl })).resolves.toEqual({
            status: "found",
            place: { country: "SG", region: "Jurong Island" },
        });
    });

    it("keeps a province, a district or a suburb as the area typed, not the whole country", async () => {
        const cases: Array<[object, object]> = [
            [
                {
                    category: "boundary",
                    addresstype: "province",
                    name: "Zeeland",
                    address: { province: "Zeeland", country_code: "nl" },
                },
                { country: "NL", region: "Zeeland" },
            ],
            [
                {
                    category: "place",
                    addresstype: "suburb",
                    name: "Jurong West",
                    address: { suburb: "Jurong West", city: "Singapore", country_code: "sg" },
                },
                { country: "SG", region: "Jurong West" },
            ],
            [
                {
                    category: "boundary",
                    addresstype: "district",
                    name: "Kowloon City District",
                    address: { country_code: "hk" },
                },
                { country: "HK", region: "Kowloon City District" },
            ],
        ];
        for (const [hit, place] of cases) {
            const { fetchImpl } = nominatim([hit]);
            await expect(lookUpPlace("somewhere", { fetchImpl })).resolves.toEqual({
                status: "found",
                place,
            });
        }
    });

    it("refuses roads, shops, buildings and hamlets", async () => {
        for (const hit of [
            {
                category: "highway",
                addresstype: "road",
                address: { road: "Main St", country_code: "us" },
            },
            {
                category: "shop",
                addresstype: "shop",
                address: { city: "Austin", country_code: "us" },
            },
            {
                category: "building",
                addresstype: "building",
                address: { city: "Austin", country_code: "us" },
            },
            {
                category: "place",
                addresstype: "hamlet",
                address: { county: "Kent", country_code: "gb" },
            },
            // A city-sized addresstype under a POI's category is still the POI.
            {
                category: "amenity",
                addresstype: "city",
                address: { city: "Austin", country_code: "us" },
            },
        ]) {
            const { fetchImpl } = nominatim([hit]);
            await expect(lookUpPlace("x", { fetchImpl })).resolves.toEqual({ status: "not-found" });
        }
    });

    it("says nothing was found for an empty answer or empty text, without asking for the latter", async () => {
        const { asked, fetchImpl } = nominatim([]);
        await expect(lookUpPlace("Nowhere-ville", { fetchImpl })).resolves.toEqual({
            status: "not-found",
        });
        await expect(lookUpPlace("   ", { fetchImpl })).resolves.toEqual({ status: "not-found" });
        expect(asked).toHaveLength(1);
    });

    it("says the geocoder could not be reached when it is down, rate-limits or answers nonsense", async () => {
        const warn = quiet();
        for (const fetchImpl of [
            (async () => {
                throw new TypeError("fetch failed");
            }) as typeof fetch,
            (async () => new Response("", { status: 429 })) as typeof fetch,
            (async () => new Response("<html>busy</html>")) as typeof fetch,
            (async () => new Response(JSON.stringify({ error: "x" }))) as typeof fetch,
        ]) {
            await expect(lookUpPlace("Baltimore", { fetchImpl })).resolves.toEqual({
                status: "unreachable",
            });
            await expect(geocodePlace("Baltimore", { fetchImpl })).resolves.toBeNull();
        }
        warn.mockRestore();
    });

    it("cannot say a place is missing when the second question fails", async () => {
        const warn = quiet();
        let calls = 0;
        const fetchImpl: typeof fetch = async () => {
            calls += 1;
            return calls === 1
                ? new Response(JSON.stringify(FDA_HITS))
                : new Response("", { status: 503 });
        };
        await expect(lookUpPlace("fda", { homeCountry: "US", fetchImpl })).resolves.toEqual({
            status: "unreachable",
        });
        warn.mockRestore();
    });
});
