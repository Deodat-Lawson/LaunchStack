/**
 * Several segments from a reviewed draft, against a real database: one
 * write for all of them, each with the name it was given, "Not a fit" in the
 * segment's own field, and the checked places stored as they were checked,
 * with no geocoder call at all. When one row cannot be written, none are.
 * Gated like the other integration suites.
 */
import { company } from "@launchstack/store/schema";
import { configureDatabase } from "@launchstack/store/client";
import type { DbClient } from "@launchstack/store/client";
import { getProgram, listPrograms } from "@launchstack/pipelines/distribution/db";

import { createFounderWeeklyReviewTestDatabase } from "../founderWeeklyReview/testDb";

jest.mock("~/env", () => ({ env: { server: {}, client: {} } }));
const mockGeocoded: string[] = [];
jest.mock("@launchstack/pipelines/distribution/geocode", () => ({
    geocodePlace: async (text: string) => {
        mockGeocoded.push(text);
        return null;
    },
}));
let mockDb: DbClient | null = null;
jest.mock("~/server/db", () => ({
    get db() {
        return mockDb;
    },
}));

import { ProspectsError, createSegments } from "~/server/prospects/service";

const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

const SIX = [
    { name: "Third-party logistics", kinds: ["third-party logistics providers", "3pl providers"] },
    { name: "E-commerce fulfilment", kinds: ["e-commerce fulfilment centres"] },
    { name: "Returns processing", kinds: ["returns processors"] },
    { name: "Grocery distribution", kinds: ["grocery distribution centres (DCs)"] },
    { name: "Parcel carriers", kinds: ["parcel carriers"] },
    { name: "Spare-parts warehouses", kinds: ["spare-parts warehouses", "OEMs"] },
];
const NOT_A_FIT =
    "Warehouses with fewer than 50 staff, or companies that outsource all of their storage.";

describeDb("segments from a reviewed draft (integration)", () => {
    jest.setTimeout(120_000);

    let testDb: Awaited<ReturnType<typeof createFounderWeeklyReviewTestDatabase>>;
    let workspace: bigint;
    const ctx = () => ({ companyId: workspace, userId: "user-1", userPk: 1 });

    beforeAll(async () => {
        testDb = await createFounderWeeklyReviewTestDatabase();
        configureDatabase(testDb.db);
        mockDb = testDb.db;
        const [row] = await testDb.db
            .insert(company)
            .values({ name: "PickBot", numberOfEmployees: "5" })
            .returning();
        workspace = BigInt(row!.id);
    }, 120_000);

    afterAll(async () => {
        await testDb?.close();
    });

    it("creates six runnable segments with their own names, Not a fit and the checked places, and never geocodes", async () => {
        const segments = await createSegments(ctx(), {
            offering: "PickBot: picking robots that work alongside warehouse staff.",
            notFit: NOT_A_FIT,
            territories: [{ country: "SG" }, { country: "NL", region: "Rotterdam" }],
            segments: SIX,
        });

        expect(mockGeocoded).toEqual([]);
        expect(segments.map(s => s.name)).toEqual(SIX.map(s => s.name));
        for (const [i, segment] of segments.entries()) {
            const program = await getProgram(segment.id, workspace);
            expect(program).toMatchObject({
                name: SIX[i]!.name,
                categories: SIX[i]!.kinds,
                constraints: NOT_A_FIT,
                targetTerritories: [{ country: "SG" }, { country: "NL", region: "Rotterdam" }],
                // Find companies runs only on an active segment (runs route: 409 otherwise).
                status: "active",
                intent: "partners",
                createdByUserId: "user-1",
            });
            expect(segment.fields.find(f => f.key === "disqualifiers")?.value).toBe(NOT_A_FIT);
        }
    });

    it("keeps none when one segment cannot be written", async () => {
        const before = (await listPrograms(workspace)).length;
        const spy = jest.spyOn(console, "error").mockImplementation(() => {});
        await expect(
            createSegments(ctx(), {
                offering: "PickBot",
                territories: [{ country: "SG" }],
                // The fourth name is longer than its column: that row fails, so the batch does.
                segments: [
                    ...SIX.slice(0, 3),
                    { name: "n".repeat(300), kinds: ["x"] },
                    ...SIX.slice(3),
                ],
            })
        ).rejects.toBeInstanceOf(ProspectsError);
        spy.mockRestore();
        expect(await listPrograms(workspace)).toHaveLength(before);
    });
});
