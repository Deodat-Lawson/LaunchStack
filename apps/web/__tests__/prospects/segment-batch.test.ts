/**
 * POST /api/prospects/segments/batch: several segments from a reviewed draft
 * in one write. Each keeps the name it was given, shares what you sell, "Not
 * a fit" and the places checked before, and nothing is geocoded again: six
 * segments, zero lookups. A failed write keeps none. The database is a fake
 * here; segment-batch.integration.test.ts runs the same against Postgres.
 */
import type { NextRequest } from "next/server";

jest.mock("~/env", () => ({ env: { server: {}, client: {} } }));
jest.mock("~/lib/require-workspace-context", () => ({
    requireWorkspaceContext: jest.fn(async () => ({
        success: true,
        data: { companyId: 5n, authUserId: "user-1", userPk: 1 },
    })),
}));

const mockGeocode = jest.fn();
jest.mock("@launchstack/pipelines/distribution/geocode", () => ({
    geocodePlace: (...args: unknown[]) => mockGeocode(...args),
}));

type Row = Record<string, unknown> & { id: string; name: string };
const mockStored: Row[] = [];
const mockTransactions: Row[][] = [];
let mockFailWrite = false;
jest.mock("~/server/db", () => ({
    db: {
        // Headquarters reads (createSegment's) would land here; none must happen.
        select: () => {
            throw new Error("nothing should be read before the write");
        },
        transaction: async (fn: (tx: unknown) => Promise<void>) => {
            const pending: Row[] = [];
            await fn({
                insert: () => ({
                    values: async (rows: Row[]) => {
                        if (mockFailWrite)
                            throw new Error("value too long for type character varying(256)");
                        pending.push(...rows);
                    },
                }),
            });
            mockTransactions.push(pending);
            mockStored.push(...pending);
        },
    },
}));
jest.mock("@launchstack/pipelines/distribution/db", () => ({
    ...jest.requireActual("@launchstack/pipelines/distribution/db"),
    listPrograms: async () =>
        mockStored.map(row => ({
            ...row,
            companyId: 5n,
            hsCodes: [],
            knownPartnerDomains: [],
            customerDomains: [],
            createdAt: new Date("2026-12-06T10:00:00Z"),
            updatedAt: null,
        })),
}));

import { POST } from "~/app/api/prospects/segments/batch/route";

const SIX = [
    { name: "Third-party logistics", kinds: ["third-party logistics providers", "3pl providers"] },
    { name: "E-commerce fulfilment", kinds: ["e-commerce fulfilment centres"] },
    { name: "Returns processing", kinds: ["returns processors"] },
    { name: "Grocery distribution", kinds: ["grocery distribution centres (DCs)"] },
    { name: "Parcel carriers", kinds: ["parcel carriers"] },
    { name: "Spare-parts warehouses", kinds: ["spare-parts warehouses", "OEMs"] },
];

const BATCH = {
    offering: "PickBot: picking robots that work alongside warehouse staff.",
    notFit: "Warehouses with fewer than 50 staff, or companies that outsource all of their storage.",
    territories: [{ country: "sg" }, { country: "NL", region: "Rotterdam" }, { country: "SG" }],
    segments: SIX,
};

function post(body: unknown, locale?: string) {
    return POST(
        new Request("http://localhost/api/prospects/segments/batch", {
            method: "POST",
            headers: {
                "content-type": "application/json",
                ...(locale ? { cookie: `ls-locale=${locale}.1` } : {}),
            },
            body: JSON.stringify(body),
        }) as unknown as NextRequest
    );
}

beforeEach(() => {
    mockGeocode.mockReset();
    mockStored.length = 0;
    mockTransactions.length = 0;
    mockFailWrite = false;
});

describe("POST /api/prospects/segments/batch", () => {
    it("creates six segments in one write, with zero geocoder calls", async () => {
        const res = await post(BATCH);
        expect(res.status).toBe(201);
        const { segments } = (await res.json()) as {
            segments: Array<{
                id: string;
                name: string;
                status: string;
                confirmedAt: string | null;
            }>;
        };
        expect(segments.map(s => s.name)).toEqual(SIX.map(s => s.name));
        expect(mockGeocode).not.toHaveBeenCalled();
        expect(mockTransactions).toHaveLength(1);
        expect(mockTransactions[0]).toHaveLength(6);
        // Runnable at once, like createSegment's: active, so confirmed.
        expect(segments.every(s => s.confirmedAt !== null)).toBe(true);
    });

    it("stores each name as given, its own kinds, and the shared answers", async () => {
        await post(BATCH);
        const [first] = mockTransactions[0]!;
        expect(first).toMatchObject({
            companyId: 5n,
            createdByUserId: "user-1",
            name: "Third-party logistics",
            offering: BATCH.offering,
            categories: ["third-party logistics providers", "3pl providers"],
            // The checked places, as they were checked: never looked up again.
            targetTerritories: [{ country: "SG" }, { country: "NL", region: "Rotterdam" }],
            // "Not a fit" where the segment's own field keeps it (patchSegment's disqualifiers).
            constraints: BATCH.notFit,
            // Buyers of what you sell, as a single new segment's.
            partnerKinds: ["customer"],
            intent: "partners",
            status: "active",
        });
        expect(mockTransactions[0]!.map(row => row.categories)).toEqual(SIX.map(s => s.kinds));
        expect(new Set(mockTransactions[0]!.map(row => row.id)).size).toBe(6);
    });

    it("keeps no Not a fit when there is none", async () => {
        await post({ ...BATCH, notFit: "   " });
        expect(mockTransactions[0]!.every(row => row.constraints === null)).toBe(true);
    });

    it("keeps none when the write fails, and says so", async () => {
        mockFailWrite = true;
        const spy = jest.spyOn(console, "error").mockImplementation(() => {});
        const res = await post(BATCH);
        spy.mockRestore();
        expect(res.status).toBe(500);
        expect(await res.json()).toEqual({
            error: "The segments couldn't be created, so none were kept. Try again.",
        });
        expect(mockStored).toHaveLength(0);
    });

    it("says it in the reader's language", async () => {
        mockFailWrite = true;
        const spy = jest.spyOn(console, "error").mockImplementation(() => {});
        const res = await post(BATCH, "zh-CN");
        spy.mockRestore();
        expect((await res.json()).error).toBe("未能创建这些细分市场，因此一个都没有保留。请重试。");
    });

    it("trims names and kinds and drops repeated kinds", async () => {
        await post({
            ...BATCH,
            segments: [
                {
                    name: "  E-commerce fulfilment ",
                    kinds: [" LNG carriers", "lng carriers", "", "tankers"],
                },
            ],
        });
        expect(mockTransactions[0]![0]).toMatchObject({
            name: "E-commerce fulfilment",
            categories: ["LNG carriers", "tankers"],
        });
    });
});

describe("POST /api/prospects/segments/batch: what it refuses", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `x${i}`);
    const cases: Array<[string, unknown, string, Record<string, unknown>]> = [
        [
            "no segments",
            { ...BATCH, segments: [] },
            "Create 1 to 12 segments at a time; this has 0.",
            { field: "segments" },
        ],
        [
            "thirteen segments",
            {
                ...BATCH,
                segments: Array.from({ length: 13 }, (_, i) => ({ name: `S${i}`, kinds: ["k"] })),
            },
            "Create 1 to 12 segments at a time; this has 13.",
            { field: "segments" },
        ],
        [
            "a segment with no name",
            { ...BATCH, segments: [SIX[0], { name: "  ", kinds: ["k"] }] },
            "Every segment needs a name.",
            { field: "name", index: 1 },
        ],
        [
            "a name over 256 characters",
            { ...BATCH, segments: [{ name: "n".repeat(257), kinds: ["k"] }] },
            "A segment name can be up to 256 characters; one is 257.",
            { field: "name", index: 0 },
        ],
        [
            "a segment with no kinds",
            { ...BATCH, segments: [{ name: "Energy", kinds: [" "] }] },
            "Every segment needs at least one kind of buyer.",
            { field: "kinds", index: 0 },
        ],
        [
            "21 kinds",
            { ...BATCH, segments: [{ name: "Energy", kinds: many(21) }] },
            "Up to 20 kinds of buyer fit in one segment; this has 21.",
            { field: "kinds", index: 0 },
        ],
        [
            "a kind over 128 characters",
            { ...BATCH, segments: [{ name: "Energy", kinds: ["k".repeat(129)] }] },
            "Each kind of buyer can be up to 128 characters; one is 129. Separate kinds with commas.",
            { field: "kinds", index: 0 },
        ],
        ["no offering", { ...BATCH, offering: " " }, "Say what you sell.", { field: "offering" }],
        [
            "a long offering",
            { ...BATCH, offering: "o".repeat(4_001) },
            "“What you sell” is 4,001 characters; it can be up to 4,000.",
            { field: "offering" },
        ],
        [
            "a long Not a fit",
            { ...BATCH, notFit: "n".repeat(4_001) },
            "“Not a fit” is 4,001 characters; it can be up to 4,000.",
            { field: "notFit" },
        ],
        [
            "no places",
            { ...BATCH, territories: [] },
            "Say where to look: a city, a state or a country.",
            { field: "places" },
        ],
        [
            "21 places",
            { ...BATCH, territories: Array.from({ length: 21 }, () => ({ country: "NL" })) },
            "Up to 20 places fit in one segment; this has 21.",
            { field: "places" },
        ],
        [
            "a country that is not a code",
            { ...BATCH, territories: [{ country: "Netherlands" }] },
            "Use two-letter country codes, for example NL, DE, GB",
            { field: "places" },
        ],
    ];

    it.each(cases)("refuses %s, naming the answer", async (_label, body, message, extra) => {
        const res = await post(body);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: message, ...extra });
        expect(mockTransactions).toHaveLength(0);
        expect(mockGeocode).not.toHaveBeenCalled();
    });

    it("refuses a body that isn't a batch", async () => {
        const res = await post({ segments: "six" });
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: "Validation failed" });
    });
});
