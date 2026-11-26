/** The publishing gate checks every extracted claim, including claims after the draft preview's cap. */
const mockInvoke = jest.fn();
const mockRetrieve = jest.fn();
jest.mock("@launchstack/tools/llm", () => ({
    invokeToolStructured: (...args: unknown[]) => mockInvoke(...args),
}));
jest.mock("@launchstack/tools/grounded-retrieval", () => ({
    retrieveCompanySnippets: (...args: unknown[]) => mockRetrieve(...args),
    SNIPPET_POLICIES: { pinpoint: {} },
}));
jest.mock("~/server/workspace-models/scope", () => ({
    withWorkspaceChatModels: (_company: unknown, _use: unknown, fn: () => unknown) => fn(),
}));
/** The workspace's company profile; empty unless a test fills it. */
const mockProfile = jest.fn();
jest.mock("@launchstack/tools/company-context", () => ({
    getCompanyProfileLines: (...args: unknown[]) => mockProfile(...args),
}));

import * as claimEvidence from "@launchstack/tools/claim-evidence";
import { claimGate } from "~/server/brand/claim-gate";

const CLAIMS = [
    "We roast coffee",
    "We sell beans",
    "We ship locally",
    "We sell wholesale",
    "We serve cafes",
    "Our coffee cures diabetes",
];

beforeEach(() => {
    jest.clearAllMocks();
    mockProfile.mockResolvedValue([]);
    mockRetrieve.mockImplementation(async ({ query }: { query: string }) => ({
        results:
            query === CLAIMS[5]
                ? []
                : [{ pageContent: query, metadata: { documentTitle: "Company profile" } }],
    }));
    mockInvoke.mockImplementation(async (_model, _schema, _messages, name: string) => ({
        result:
            name === "claim_list"
                ? { claims: CLAIMS }
                : {
                      verdicts: CLAIMS.map((_, index) => ({
                          index,
                          verdict: "supported",
                          reason: "Stated.",
                      })),
                  },
    }));
});

afterEach(() => {
    jest.restoreAllMocks();
});

it("blocks an unsupported sixth claim even when the first five are supported", async () => {
    expect(await claimGate(1n, "reviewer", CLAIMS.join(". "))).toMatchObject({
        code: "unsupported_claims",
        unavailable: false,
        claims: [{ claim: CLAIMS[5], support: "unsupported" }],
    });
    expect(mockRetrieve).toHaveBeenCalledWith(expect.objectContaining({ query: CLAIMS[5] }));
});

it("allows a post with more than five claims when every claim is supported", async () => {
    mockRetrieve.mockImplementation(async ({ query }: { query: string }) => ({
        results: [{ pageContent: query, metadata: { documentTitle: "Company profile" } }],
    }));
    expect(await claimGate(1n, "reviewer", CLAIMS.join(". "))).toBeNull();
    expect(mockRetrieve).toHaveBeenCalledTimes(6);
});

describe("with a company profile", () => {
    const PROFILE = [
        { label: "Company name", text: "Harbor Coffee" },
        { label: "Company description", text: "Harbor Coffee roasts beans for cafes." },
        { label: "Company description", text: "It ships within the city only." },
    ];
    const FROM_PROFILE = "We roast beans for cafes";
    const NOT_SO = "We ship worldwide";
    const FROM_NOWHERE = "Our coffee cures diabetes";

    /** No document says any of it; the profile judgment answers per claim. */
    function workspace(claims: string[], profile: Record<string, [string, number]>) {
        mockProfile.mockResolvedValue(PROFILE);
        mockRetrieve.mockResolvedValue({ results: [] });
        mockInvoke.mockImplementation(async (_model, _schema, _messages, name: string) => ({
            result:
                name === "claim_list"
                    ? { claims }
                    : {
                          verdicts: claims.map((claim, index) => ({
                              index,
                              verdict: profile[claim]?.[0] ?? "unsupported",
                              line: profile[claim]?.[1] ?? 0,
                              reason: "From the profile.",
                          })),
                      },
        }));
    }

    it("does not ask about a post that restates the company profile", async () => {
        workspace([FROM_PROFILE], { [FROM_PROFILE]: ["supported", 2] });
        expect(await claimGate(9n, "reviewer", "We roast beans for cafes.")).toBeNull();
        expect(mockProfile).toHaveBeenCalledWith({ companyId: 9 });
        // The documents had no passage, so only the profile was asked.
        expect(mockInvoke.mock.calls.map(call => call[3])).toEqual([
            "claim_list",
            "claim_profile_judgment",
        ]);
    });

    it("still asks about what neither states and what the profile contradicts", async () => {
        workspace([FROM_PROFILE, NOT_SO, FROM_NOWHERE], {
            [FROM_PROFILE]: ["supported", 2],
            [NOT_SO]: ["contradicted", 3],
        });
        expect(await claimGate(9n, "reviewer", "A post")).toEqual({
            code: "unsupported_claims",
            unavailable: false,
            claims: [
                {
                    claim: NOT_SO,
                    support: "contradicted",
                    reason: "From the profile.",
                    source: "company-profile",
                    sourceDoc: "Company profile",
                },
                {
                    claim: FROM_NOWHERE,
                    support: "unsupported",
                    // No passage was found, so the profile's reason is the one shown.
                    reason: "From the profile.",
                    source: null,
                    sourceDoc: null,
                },
            ],
        });
    });

    it("asks when the profile cannot be read: unknown is not backed", async () => {
        workspace([FROM_PROFILE], { [FROM_PROFILE]: ["supported", 2] });
        mockProfile.mockRejectedValue(new Error("database offline"));
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        expect(await claimGate(9n, "reviewer", "We roast beans for cafes.")).toMatchObject({
            code: "unsupported_claims",
            claims: [{ claim: FROM_PROFILE, support: "unchecked" }],
        });
        expect(warn).toHaveBeenCalled();
    });
});

it("blocks when the claim check cannot run", async () => {
    mockInvoke.mockRejectedValueOnce(new Error("model unavailable"));
    expect(await claimGate(1n, "reviewer", "A factual post")).toEqual({
        code: "unsupported_claims",
        unavailable: true,
        claims: [],
    });
});

it.each([
    {
        claims: CLAIMS.slice(0, 5).map(claim => ({
            claim,
            support: "supported" as const,
            match: null,
        })),
        totalClaimsFound: 6,
    },
    { claims: [], totalClaimsFound: 0, unavailable: true },
])("requires acknowledgement when the check is incomplete", async result => {
    jest.spyOn(claimEvidence, "checkClaimSources").mockResolvedValueOnce(result);
    expect(await claimGate(1n, "reviewer", "A factual post")).toMatchObject({
        code: "unsupported_claims",
        unavailable: true,
    });
});
