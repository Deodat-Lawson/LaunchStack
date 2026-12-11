import { describe, expect, it } from "vitest";

import {
    bestTerritoryFit,
    headquartersIn,
    listingPlacesIn,
    locateFromEvidence,
    mentionsPlace,
    parsePlace,
    parsePlaces,
    placeLabel,
    territoryFit,
    territoryOfListing,
    whereLabel,
} from "./locate";

describe("locateFromEvidence", () => {
    const baltimore = { country: "US", region: "Baltimore" };

    it("takes the location a result states, not the search's", () => {
        // A Baltimore search that returns a San Francisco company.
        expect(
            locateFromEvidence("Mango — AI notes. Located in San Francisco, CA, USA.", baltimore)
        ).toEqual({ country: "US", region: null });
        expect(locateFromEvidence("Charm City Roasters, Baltimore, MD, USA", baltimore)).toEqual({
            country: "US",
            region: "Baltimore",
        });
    });

    it("knows nothing when the result says nothing (a .com is not a country)", () => {
        expect(locateFromEvidence("Coffee subscriptions for offices", baltimore)).toEqual({
            country: null,
            region: null,
        });
    });

    it("reads a country named in the text, and not one guessed from a domain", () => {
        expect(locateFromEvidence("Kaffeerösterei", baltimore).country).toBeNull();
        expect(locateFromEvidence("Roasters in Germany and Austria", baltimore).country).toBe("DE");
    });

    it("takes the wanted city as the wanted country, whatever else the text names", () => {
        const here = { country: "US", region: "Baltimore" };
        expect(locateFromEvidence("Fine foods in Baltimore, MD", baltimore)).toEqual(here);
        expect(
            locateFromEvidence("Roasted in Baltimore, beans from Ethiopia and Germany", baltimore)
        ).toEqual(here);
    });

    it("has no territory to break ties with for a lookalike", () => {
        expect(locateFromEvidence("Roasters in Germany", null).country).toBe("DE");
        expect(locateFromEvidence("Roasters", null).country).toBeNull();
    });

    it("prefers the wanted country when the text names several", () => {
        expect(
            locateFromEvidence("Offices in Germany and the United States", baltimore).country
        ).toBe("US");
    });
});

describe("territoryFit", () => {
    it("is out only on evidence, unknown otherwise", () => {
        const nl = { country: "NL" };
        expect(territoryFit({ country: "DE" }, nl)).toBe("out");
        expect(territoryFit({ country: null }, nl)).toBe("unknown");
        expect(territoryFit({ country: "NL" }, nl)).toBe("in");
    });

    it("checks the city or region when the territory names one", () => {
        const balt = { country: "US", region: "Baltimore" };
        expect(territoryFit({ country: "US", city: "Baltimore" }, balt)).toBe("in");
        expect(territoryFit({ country: "US", city: "San Francisco" }, balt)).toBe("out");
        expect(territoryFit({ country: "US" }, balt)).toBe("unknown");
    });

    it("takes the best fit across a segment's territories", () => {
        const ts = [{ country: "NL" }, { country: "DE" }];
        expect(bestTerritoryFit({ country: "DE" }, ts)).toBe("in");
        expect(bestTerritoryFit({ country: "FR" }, ts)).toBe("out");
        expect(bestTerritoryFit({ country: null }, ts)).toBe("unknown");
    });
});

describe("helpers", () => {
    it("matches places as whole words", () => {
        expect(mentionsPlace("Baltimore, MD", "baltimore")).toBe(true);
        expect(mentionsPlace("Baltimoreans love coffee", "Baltimore")).toBe(false);
        expect(mentionsPlace("Brussels", "us")).toBe(false);
    });
});

describe("parsePlace", () => {
    it("reads places the way people write them", () => {
        expect(parsePlace("Baltimore, MD, USA")).toEqual({ country: "US", region: "Baltimore" });
        expect(parsePlace("Amsterdam, Netherlands")).toEqual({
            country: "NL",
            region: "Amsterdam",
        });
        expect(parsePlace("Germany")).toEqual({ country: "DE" });
        expect(parsePlace("NL")).toEqual({ country: "NL" });
        expect(parsePlace("London, UK")).toEqual({ country: "GB", region: "London" });
    });

    it("offline, knows no state codes: a code that is not a country falls to the company's", () => {
        // The geocoder resolves "Austin, TX"; this fallback only reads countries.
        expect(parsePlace("Austin, TX", "US")).toEqual({ country: "US", region: "Austin" });
        expect(parsePlace("Austin, TX")).toBeNull();
    });

    it("gives a bare city the company's own country, and nothing without one", () => {
        expect(parsePlace("Austin", "US")).toEqual({ country: "US", region: "Austin" });
        expect(parsePlace("Austin")).toBeNull();
    });

    it("splits several places on ';' or new lines, never on commas", () => {
        expect(parsePlaces("Baltimore, MD, USA; Netherlands\nBerlin, Germany")).toEqual([
            { country: "US", region: "Baltimore" },
            { country: "NL" },
            { country: "DE", region: "Berlin" },
        ]);
    });

    it("labels a territory for people", () => {
        expect(placeLabel({ country: "US", region: "Baltimore" })).toBe("Baltimore, United States");
        expect(placeLabel({ country: "NL" })).toBe("Netherlands");
    });
});

describe("stated headquarters", () => {
    it("beats the country a search was aimed at", () => {
        const text =
            "Astrolkwx B.V. employs 15 people. Headquartered in Rotterdam, South Holland, Netherlands, with an office in Oud-Beijerland.";
        expect(headquartersIn(text)).toMatchObject({ country: "NL", city: "Rotterdam" });
        expect(locateFromEvidence(`${text} Ships to Singapore.`, { country: "SG" })).toEqual({
            country: "NL",
            region: "Rotterdam",
        });
    });

    it("reads hub countries the free place search has no map for", () => {
        expect(headquartersIn("Headquartered in Piraeus, Greece.")?.country).toBe("GR");
        expect(headquartersIn("Headquartered in Hong Kong, China.")?.country).toBe("HK");
        expect(
            headquartersIn(
                "Headquartered in Ho Chi Minh City, Vietnam, with presence in Hong Kong."
            )?.country
        ).toBe("VN");
    });

    it("says nothing when the clause names no country or two", () => {
        expect(headquartersIn("Headquartered in Rotterdam.")).toBeNull();
        expect(headquartersIn("Headquartered in Norway and Denmark.")).toBeNull();
        expect(headquartersIn("We sell turkey sandwiches in Chile con carne bowls.")).toBeNull();
    });

    it("labels a worldwide run", () => {
        expect(whereLabel([])).toBe("Anywhere in the world");
        expect(whereLabel([{ country: "GR" }, { country: "NL", region: "Rotterdam" }])).toBe(
            "Greece; Rotterdam, Netherlands"
        );
    });
});

describe("territoryOfListing", () => {
    const oslo = { country: "NO", region: "Oslo" };
    const bergen = { country: "NO", region: "Bergen" };
    const norway = { country: "NO" };
    const sweden = { country: "SE" };
    /** A listing with nothing but what a test gives it. */
    const listing = (given: Parameters<typeof listingPlacesIn>[0]) => given;

    it("is the area the listing's fields put the company in, not the first in its country", () => {
        const inBergen = listing({ country: "NO", region: "Bergen", city: "Bergen" });
        expect(territoryOfListing(inBergen, [oslo, bergen])).toEqual(bergen);
        expect(territoryOfListing(inBergen, [bergen, oslo])).toEqual(bergen);
        expect(territoryOfListing(listing({ country: "SE" }), [oslo, sweden])).toEqual(sweden);
    });

    it("reads the listing's own words when its fields name no city", () => {
        // Found while searching Oslo: gather kept no region, the description names Bergen.
        const words = listing({
            country: "NO",
            name: "Vestland Fulfilment AS",
            description: "Fulfilment and warehousing for webshops in Bergen.",
        });
        expect(territoryOfListing(words, [oslo, bergen])).toEqual(bergen);
        expect(listingPlacesIn(words, bergen)).toBe(true);
        expect(listingPlacesIn(words, oslo)).toBe(false);
        // No country known either: naming the city is enough, in the words or in a field.
        expect(territoryOfListing({ ...words, country: null }, [oslo, bergen])).toEqual(bergen);
        expect(
            territoryOfListing(listing({ country: null, city: "Bergen" }), [oslo, bergen])
        ).toEqual(bergen);
        // The name counts, as a whole word.
        const named = listing({ country: null, name: "Bergen Fulfilment AS" });
        expect(territoryOfListing(named, [oslo, bergen])).toEqual(bergen);
        expect(territoryOfListing(listing({ country: null, name: "Bergenser AS" }), [bergen])).toBe(
            null
        );
    });

    it("names none when the listing says nothing about where", () => {
        const silent = listing({ country: "NO", description: "Fulfilment for webshops." });
        expect(territoryOfListing(silent, [oslo, bergen])).toBeNull();
        expect(territoryOfListing(listing({ country: null }), [oslo, bergen, sweden])).toBeNull();
        expect(territoryOfListing(silent, [])).toBeNull();
        expect(listingPlacesIn(silent, oslo)).toBe(false);
    });

    it("lets fields go before words, and a city before the country around it", () => {
        // Fields say Oslo; the description also mentions Bergen.
        const both = listing({
            country: "NO",
            region: "Oslo",
            description: "Warehouses in Oslo and Bergen.",
        });
        expect(territoryOfListing(both, [bergen, oslo])).toEqual(oslo);
        // Words alone: the first area they name, in the list's order.
        const wordsOnly = listing({ country: "NO", description: "Warehouses in Oslo and Bergen." });
        expect(territoryOfListing(wordsOnly, [bergen, oslo])).toEqual(bergen);
        // A segment with a country and a city in it: the city when the listing names it,
        expect(territoryOfListing(both, [norway, oslo])).toEqual(oslo);
        expect(territoryOfListing(wordsOnly, [norway, bergen])).toEqual(bergen);
        // the country when it names no city of the segment's.
        const elsewhere = listing({ country: "NO", region: "Tromso" });
        expect(territoryOfListing(elsewhere, [oslo, norway])).toEqual(norway);
    });

    it("does not let words overrule a country or city known to be elsewhere", () => {
        const swedish = listing({
            country: "SE",
            description: "Ships from Gothenburg to Oslo and Bergen.",
        });
        expect(territoryOfListing(swedish, [oslo, bergen])).toBeNull();
        expect(listingPlacesIn(swedish, oslo)).toBe(false);
        const inOslo = listing({ country: "NO", city: "Oslo", description: "Also in Bergen." });
        expect(listingPlacesIn(inOslo, bergen)).toBe(false);
        // A whole country is named by the country field alone.
        expect(listingPlacesIn(listing({ country: null, description: "Norway" }), norway)).toBe(
            false
        );
        expect(listingPlacesIn(listing({ country: "NO" }), norway)).toBe(true);
    });
});
