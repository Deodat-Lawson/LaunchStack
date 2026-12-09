/**
 * Where a new segment looks. Places are resolved by the geocoder; "fda" (an
 * office and a Liberian community, not a place) is refused by name under
 * Where instead of becoming Tchien, Liberia; "Worldwide" means no territory
 * and wins over places beside it; the offline reader stands in only when
 * the geocoder cannot be reached. New segments look for customers.
 */
import type { ProgramInput, ProgramRecord } from "@launchstack/pipelines/distribution/types";

const mockLookUp = jest.fn();
jest.mock("@launchstack/pipelines/distribution/geocode", () => ({
    lookUpPlace: (...args: unknown[]) => mockLookUp(...args),
    geocodePlace: async () => null,
}));

const mockCreateProgram = jest.fn();
const mockUpdateProgram = jest.fn();
jest.mock("@launchstack/pipelines/distribution/db", () => ({
    createProgram: (...args: unknown[]) => mockCreateProgram(...args),
    updateProgram: (...args: unknown[]) => mockUpdateProgram(...args),
    getProgram: jest.fn(async () => mockCurrent),
    listPartners: jest.fn(async () => []),
    listRuns: jest.fn(async () => []),
    listExclusions: jest.fn(async () => ({ domains: [], keys: [] })),
}));

// No company profile: no headquarters, so no home country.
jest.mock("~/server/db", () => ({
    db: {
        select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    },
}));
jest.mock("~/lib/require-workspace-context", () => ({
    requireWorkspaceContext: jest.fn(),
}));

import { handleProspectsError } from "~/app/api/prospects/_http";
import { createSegment, patchSegment, ProspectsError } from "~/server/prospects/service";

const ctx = { companyId: 1n, userId: "u1", userPk: 1 };
let mockCurrent: ProgramRecord;

const answers = {
    name: "Shipping lines · fda",
    offering: "Maritime risk intelligence",
    industries: ["shipping lines"],
};

beforeEach(() => {
    jest.clearAllMocks();
    mockCreateProgram.mockImplementation(
        async ({ input }: { input: ProgramInput }) =>
            ({
                ...input,
                id: "prog-1",
                companyId: 1n,
                createdByUserId: "u1",
                constraints: null,
                status: "active",
                createdAt: new Date("2026-11-29T00:00:00Z"),
                updatedAt: null,
            }) as ProgramRecord
    );
    mockCurrent = {
        id: "prog-1",
        companyId: 1n,
        createdByUserId: "u1",
        name: "NL",
        offering: "x",
        categories: [],
        hsCodes: [],
        targetTerritories: [{ country: "NL" }],
        partnerKinds: ["customer"],
        constraints: null,
        knownPartnerDomains: [],
        customerDomains: [],
        intent: "partners",
        status: "active",
        createdAt: new Date("2026-10-01T00:00:00Z"),
        updatedAt: null,
    };
    mockUpdateProgram.mockImplementation(async (_id: string, _c: bigint, patch: object) => {
        mockCurrent = { ...mockCurrent, ...patch } as ProgramRecord;
        return mockCurrent;
    });
});

const stored = () => (mockCreateProgram.mock.calls[0]![0] as { input: ProgramInput }).input;

describe("createSegment", () => {
    it("looks for customers", async () => {
        mockLookUp.mockResolvedValue({ status: "found", place: { country: "NL" } });
        await createSegment(ctx, { ...answers, places: ["Netherlands"] });
        expect(stored().partnerKinds).toEqual(["customer"]);
        expect(stored().targetTerritories).toEqual([{ country: "NL" }]);
    });

    it("refuses a place the geocoder does not know as a place, naming it, under Where", async () => {
        mockLookUp.mockResolvedValue({ status: "not-found" });
        const refusal = createSegment(ctx, { ...answers, places: ["fda"] });
        await expect(refusal).rejects.toBeInstanceOf(ProspectsError);
        await expect(refusal).rejects.toMatchObject({
            status: 400,
            message:
                "“fda” isn't a place we can find. Name a city, a state or a country, such as “Austin, Texas”, or Worldwide.",
            extra: { field: "places" },
        });
        expect(mockCreateProgram).not.toHaveBeenCalled();
    });

    it("answers the refusal in the reader's language with the field, as the route does", async () => {
        mockLookUp.mockResolvedValue({ status: "not-found" });
        const err = await createSegment(ctx, { ...answers, places: ["fda"] }).catch(
            (e: unknown) => e
        );
        const request = new Request("http://localhost/api/prospects/segments", {
            headers: { cookie: "ls-locale=zh-CN.1" },
        });
        const response = handleProspectsError("POST segments", err, request);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
            error: "找不到“fda”这个地点。请填写城市、州或国家，例如“Austin, Texas”，或填写“全球”。",
            field: "places",
        });
    });

    it("stores Worldwide as no territory, in any case and either language, without asking the geocoder", async () => {
        for (const word of ["Worldwide", "ANYWHERE", " global ", "全球", "全世界"]) {
            mockCreateProgram.mockClear();
            const segment = await createSegment(ctx, { ...answers, places: [word] });
            expect(stored().targetTerritories).toEqual([]);
            expect(segment.headline).toBe("shipping lines worldwide");
        }
        expect(mockLookUp).not.toHaveBeenCalled();
    });

    it("lets Worldwide win over places named beside it, even one that is not a place", async () => {
        await createSegment(ctx, {
            ...answers,
            countries: ["NL"],
            places: ["Baltimore, MD; fda", "worldwide"],
        });
        expect(stored().targetTerritories).toEqual([]);
        expect(mockLookUp).not.toHaveBeenCalled();
    });

    it("reads a place offline only when the geocoder cannot be reached", async () => {
        jest.spyOn(console, "warn").mockImplementation(() => undefined);
        mockLookUp.mockResolvedValue({ status: "unreachable" });
        await createSegment(ctx, { ...answers, places: ["Amsterdam, Netherlands"] });
        expect(stored().targetTerritories).toEqual([{ country: "NL", region: "Amsterdam" }]);
    });

    it("says it could not look a place up when it cannot be read offline either", async () => {
        mockLookUp.mockResolvedValue({ status: "unreachable" });
        await expect(createSegment(ctx, { ...answers, places: ["Austin"] })).rejects.toMatchObject({
            status: 400,
            message:
                "Couldn't look up “Austin” just now. Add its country, such as “Austin, USA”, or try again in a minute.",
            extra: { field: "places" },
        });
    });

    it("keeps every place it found, in order, and stops at the first it cannot", async () => {
        mockLookUp
            .mockResolvedValueOnce({
                status: "found",
                place: { country: "US", region: "Baltimore" },
            })
            .mockResolvedValueOnce({ status: "not-found" });
        await expect(
            createSegment(ctx, { ...answers, places: ["Baltimore, MD; fda"] })
        ).rejects.toMatchObject({ extra: { field: "places" } });
        expect(mockLookUp.mock.calls.map(c => c[0])).toEqual(["Baltimore, MD", "fda"]);
    });
});

describe("patchSegment Where", () => {
    it("accepts Worldwide as no territory, and it wins over codes beside it", async () => {
        await patchSegment(ctx, "prog-1", { geographies: ["Worldwide"] });
        expect(mockUpdateProgram).toHaveBeenLastCalledWith("prog-1", 1n, {
            targetTerritories: [],
        });
        await patchSegment(ctx, "prog-1", { geographies: "NL, 全球" });
        expect(mockUpdateProgram).toHaveBeenLastCalledWith("prog-1", 1n, {
            targetTerritories: [],
        });
    });

    it("refuses Worldwide on a segment that recruits resellers, under Where, and changes nothing", async () => {
        mockCurrent = { ...mockCurrent, partnerKinds: ["distributor"] };
        const refused = patchSegment(ctx, "prog-1", { geographies: ["Worldwide"] });
        await expect(refused).rejects.toMatchObject({
            status: 400,
            extra: { field: "geographies" },
            copy: { key: "growth.server.errors.worldwideResellers" },
        });
        expect(mockUpdateProgram).not.toHaveBeenCalled();
        // A segment the old form made (distributor, retailer, wholesaler) is customers: allowed.
        mockCurrent = { ...mockCurrent, partnerKinds: ["distributor", "retailer", "wholesaler"] };
        await patchSegment(ctx, "prog-1", { geographies: ["Worldwide"] });
        expect(mockUpdateProgram).toHaveBeenLastCalledWith("prog-1", 1n, {
            targetTerritories: [],
        });
    });

    it("still reads country codes, and refuses what is neither", async () => {
        await patchSegment(ctx, "prog-1", { geographies: ["NL", "US:Baltimore"] });
        expect(mockUpdateProgram).toHaveBeenLastCalledWith("prog-1", 1n, {
            targetTerritories: [{ country: "NL" }, { country: "US", region: "Baltimore" }],
        });
        await expect(
            patchSegment(ctx, "prog-1", { geographies: ["Netherlands"] })
        ).rejects.toMatchObject({ status: 400 });
    });
});
