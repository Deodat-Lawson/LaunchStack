/**
 * Where the company itself is, for a new segment's first draft. Its profile's
 * headquarters fact goes through the geocoder; a name the geocoder knows is
 * not a place (an office, a building) stays unknown, as a typed place does,
 * and only a geocoder that cannot be reached sends it to the offline reader.
 */
const mockLookUp = jest.fn();
jest.mock("@launchstack/pipelines/distribution/geocode", () => ({
    lookUpPlace: (...args: unknown[]) => mockLookUp(...args),
    geocodePlace: async () => null,
}));
jest.mock("@launchstack/pipelines/distribution/db", () => ({}));

let mockHeadquarters: string | null = null;
jest.mock("~/server/db", () => ({
    db: {
        select: () => ({
            from: () => ({
                where: () => ({
                    limit: async () =>
                        mockHeadquarters
                            ? [{ metadata: { company: { headquarters: mockHeadquarters } } }]
                            : [],
                }),
            }),
        }),
    },
}));
jest.mock("@launchstack/tools/company-context", () => ({
    getCompanyIdentity: async () => ({ data: { description: "Risk software for shipping." } }),
    readFact: (fact: unknown) => fact,
}));
jest.mock("~/lib/require-workspace-context", () => ({ requireWorkspaceContext: jest.fn() }));

import { suggestSegment } from "~/server/prospects/service";

const ctx = { companyId: 1n, userId: "u1", userPk: 1 };

beforeEach(() => {
    jest.clearAllMocks();
    mockHeadquarters = "Harbour House, Netherlands";
});

describe("the company's own place in a first draft", () => {
    it("is left out when the geocoder knows the headquarters is not a place", async () => {
        mockLookUp.mockResolvedValue({ status: "not-found" });
        const draft = await suggestSegment(ctx);
        expect(draft.place).toBeNull();
        expect(draft.basis.headquarters).toBe(false);
    });

    it("is read offline only when the geocoder cannot be reached", async () => {
        mockLookUp.mockResolvedValue({ status: "unreachable" });
        const draft = await suggestSegment(ctx);
        expect(draft.place).toBe("Harbour House, Netherlands");
    });

    it("is the geocoder's place when it finds one", async () => {
        mockHeadquarters = "Piraeus";
        mockLookUp.mockResolvedValue({
            status: "found",
            place: { country: "GR", region: "Piraeus" },
        });
        const draft = await suggestSegment(ctx);
        expect(draft.place).toBe("Piraeus, Greece");
    });
});
