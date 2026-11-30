import { describe, expect, it } from "vitest";

import {
    bestTerritoryFit,
    headquartersIn,
    locateFromEvidence,
    mentionsPlace,
    parsePlace,
    parsePlaces,
    placeLabel,
    territoryFit,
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
