/**
 * POST /api/prospects/places/check: each place looked up once before any
 * segment is made from it, and said back as found ("ok"), found as something
 * that shares nothing with what was typed ("weak": "fda" → Tchien, Liberia),
 * or not found. The geocoder is OpenStreetMap's, answering here the way it
 * does for these places; the company's own country comes from its
 * headquarters fact, read offline.
 */
import type { NextRequest } from "next/server";

jest.mock("~/env", () => ({ env: { server: {}, client: {} } }));
jest.mock("~/lib/require-workspace-context", () => ({
    requireWorkspaceContext: jest.fn(async () => ({
        success: true,
        data: { companyId: 3n, authUserId: "user-1", userPk: 1 },
    })),
}));

const mockGeocoded: Array<{ text: string; homeCountry: string | null | undefined }> = [];
const KNOWN: Record<string, { country: string; region?: string }> = {
    "Baltimore, MD": { country: "US", region: "Baltimore" },
    fda: { country: "LR", region: "Tchien" },
    UK: { country: "GB" },
    "São Paulo": { country: "BR", region: "São Paulo" },
};
jest.mock("@launchstack/pipelines/distribution/geocode", () => ({
    geocodePlace: async (text: string, options: { homeCountry?: string | null } = {}) => {
        mockGeocoded.push({ text, homeCountry: options.homeCountry });
        return KNOWN[text] ?? null;
    },
}));

// The company profile's headquarters fact, as the service reads it.
let mockHeadquarters: string | null = "Baltimore, Maryland, United States";
jest.mock("~/server/db", () => ({
    db: {
        select: () => ({
            from: () => ({
                where: () => ({
                    limit: async () =>
                        mockHeadquarters
                            ? [
                                  {
                                      metadata: {
                                          company: {
                                              headquarters: {
                                                  value: mockHeadquarters,
                                                  status: "active",
                                                  visibility: "internal",
                                                  usage: "outreach_ok",
                                                  confidence: 0.9,
                                                  priority: "primary",
                                                  last_updated: "2026-12-01T00:00:00.000Z",
                                                  sources: [],
                                              },
                                          },
                                      },
                                  },
                              ]
                            : [],
                }),
            }),
        }),
    },
}));

import { POST } from "~/app/api/prospects/places/check/route";
import { clearRateLimitStore } from "~/lib/rate-limiter";
import { recognisablySame } from "~/server/prospects/service";

function post(body: unknown) {
    return POST(
        new Request("http://localhost/api/prospects/places/check", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        }) as unknown as NextRequest
    );
}

/** Runs the request to the end, letting the pauses between lookups pass. */
async function settled(pending: Promise<Response>): Promise<Response> {
    for (let i = 0; i < 30; i++) await jest.advanceTimersByTimeAsync(1_100);
    return pending;
}

beforeEach(() => {
    jest.useFakeTimers();
    clearRateLimitStore();
    mockGeocoded.length = 0;
    mockHeadquarters = "Baltimore, Maryland, United States";
});

afterEach(() => {
    jest.useRealTimers();
});

describe("POST /api/prospects/places/check", () => {
    it("says each place back as found, doubtful or not found, in the order typed", async () => {
        const res = await settled(post({ places: ["Baltimore, MD", "fda", "Narnia", "UK"] }));
        expect(res.status).toBe(200);
        expect((await res.json()).places).toEqual([
            {
                input: "Baltimore, MD",
                status: "ok",
                label: "Baltimore, United States",
                territory: { country: "US", region: "Baltimore" },
            },
            {
                input: "fda",
                status: "weak",
                label: "Tchien, Liberia",
                territory: { country: "LR", region: "Tchien" },
            },
            { input: "Narnia", status: "notFound", label: null, territory: null },
            {
                input: "UK",
                status: "ok",
                label: "United Kingdom",
                territory: { country: "GB" },
            },
        ]);
    });

    it("looks each place up exactly once, the same place typed twice included", async () => {
        await settled(post({ places: ["Baltimore, MD", "fda", " baltimore, md ", "UK", "fda"] }));
        expect(mockGeocoded.map(call => call.text)).toEqual(["Baltimore, MD", "fda", "UK"]);
    });

    it("tries a bare city in the company's own country, read offline from its headquarters", async () => {
        await settled(post({ places: ["fda"] }));
        expect(mockGeocoded).toEqual([{ text: "fda", homeCountry: "US" }]);

        mockGeocoded.length = 0;
        mockHeadquarters = null;
        await settled(post({ places: ["fda"] }));
        expect(mockGeocoded).toEqual([{ text: "fda", homeCountry: null }]);
    });

    it("waits a little over a second between lookups (OpenStreetMap's policy)", async () => {
        const pending = post({ places: ["Baltimore, MD", "fda", "UK"] });
        await jest.advanceTimersByTimeAsync(0);
        expect(mockGeocoded).toHaveLength(1);
        await jest.advanceTimersByTimeAsync(1_099);
        expect(mockGeocoded).toHaveLength(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(mockGeocoded).toHaveLength(2);
        await settled(pending);
        expect(mockGeocoded).toHaveLength(3);
    });

    it("reads a plain country offline when the geocoder finds nothing, but never guesses a city", async () => {
        const res = await settled(post({ places: ["Germany", "Springfield, Germany"] }));
        expect((await res.json()).places).toEqual([
            { input: "Germany", status: "ok", label: "Germany", territory: { country: "DE" } },
            { input: "Springfield, Germany", status: "notFound", label: null, territory: null },
        ]);
    });

    it("refuses an empty list, too many places, an empty place and a long one, naming the limit", async () => {
        const cases: Array<[unknown, number, string]> = [
            [{}, 400, "Add at least one place to look up."],
            [{ places: [] }, 400, "Add at least one place to look up."],
            [
                { places: Array.from({ length: 21 }, (_, i) => `Place ${i}`) },
                400,
                "Up to 20 places fit in one segment; this has 21.",
            ],
            [
                { places: ["Hamburg", "  "] },
                400,
                "One of the places is empty. Type a place or remove it.",
            ],
            [
                { places: ["x".repeat(129)] },
                400,
                "Each place can be up to 128 characters; one is 129. Separate places with “;”.",
            ],
        ];
        for (const [body, status, message] of cases) {
            const res = await post(body);
            expect(res.status).toBe(status);
            expect(await res.json()).toEqual({ error: message, field: "places" });
        }
        expect(mockGeocoded).toHaveLength(0);
    });
});

describe("recognisablySame", () => {
    it("matches on a shared word, with case and accents folded", () => {
        expect(
            recognisablySame(
                "SAO PAULO",
                { country: "BR", region: "São Paulo" },
                "São Paulo, Brazil"
            )
        ).toBe(true);
        expect(
            recognisablySame("fda", { country: "LR", region: "Tchien" }, "Tchien, Liberia")
        ).toBe(false);
    });

    it("takes a country written as a code or short name, but not a different country", () => {
        expect(recognisablySame("UK", { country: "GB" }, "United Kingdom")).toBe(true);
        expect(recognisablySame("NL", { country: "NL" }, "Netherlands")).toBe(true);
        expect(
            recognisablySame("DE", { country: "US", region: "Delaware" }, "Delaware, United States")
        ).toBe(false);
    });

    it("never counts filler words as a match", () => {
        expect(
            recognisablySame(
                "The City",
                { country: "US", region: "Kansas City" },
                "Kansas City, United States"
            )
        ).toBe(false);
    });
});
