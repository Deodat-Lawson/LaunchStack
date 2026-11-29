/**
 * The company profile is a source for the claim check. The generator writes
 * from the workspace's own description of itself, so a claim that restates
 * the profile is "supported" with the profile named as its source; documents
 * are judged exactly as before; a claim neither states stays "unsupported";
 * a claim the profile contradicts is never "supported"; and a profile that
 * cannot be read or judged never reads as support.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { configureRag, type RagPort, type RagSearchResult } from "@launchstack/retrieval";

const mockInvoke = vi.fn();
vi.mock("../src/llm", async importOriginal => ({
    ...(await importOriginal<object>()),
    invokeToolStructured: (...args: unknown[]) => mockInvoke(...args),
}));

const mockProfile = vi.fn();
vi.mock("../src/company-context", async importOriginal => ({
    ...(await importOriginal<object>()),
    getCompanyProfileLines: (...args: unknown[]) => mockProfile(...args),
}));

import {
    checkClaimSources,
    claimNeedsReview,
    COMPANY_PROFILE_SOURCE,
    judgeClaimsAgainstProfile,
    mergeProfileVerdict,
    type CheckedClaim,
} from "@launchstack/tools/claim-evidence";
import type { CompanyProfileLine } from "@launchstack/tools/company-context";

const PROFILE: CompanyProfileLine[] = [
    { label: "Company name", text: "LaunchStack Dev" },
    {
        label: "Company description",
        text: "LaunchStack Dev is a shared workspace where a team keeps its documents and asks questions that are answered from those documents with citations.",
    },
    { label: "Company description", text: "It is built for small operations teams." },
    {
        label: "Company description",
        text: "Harbor is the name of its Q4 release: it adds an importer that brings files in from other tools, and moves billing to per-seat plans.",
    },
    { label: "Industry / sector", text: "Software" },
];

const doc = (pageContent: string, title = "Release plan"): RagSearchResult =>
    ({ pageContent, metadata: { documentTitle: title, confidence: 0.81 } }) as RagSearchResult;

function rag(byQuery: Record<string, RagSearchResult[] | "throw">) {
    configureRag({
        companyEnsembleSearch: async (query: string) => {
            const hit = byQuery[query];
            if (hit === "throw") throw new Error("index offline");
            return hit ?? [];
        },
    } as unknown as RagPort);
}

type Verdict = { index: number; verdict: string; reason: string; line?: number };

/**
 * The three model calls by name: extraction, the document judgment and the
 * profile judgment. A verdict set to "throw" fails that call.
 */
function model(answers: {
    claims: string[];
    documents?: Verdict[] | "throw";
    profile?: Verdict[] | "throw";
}) {
    mockInvoke.mockImplementation(async (_model, _schema, _messages, name: string) => {
        if (name === "claim_list") return { result: { claims: answers.claims } };
        const verdicts = name === "claim_judgment" ? answers.documents : answers.profile;
        if (verdicts === "throw") throw new Error("model timeout");
        return { result: { verdicts: verdicts ?? [] } };
    });
}

const callsNamed = (name: string) => mockInvoke.mock.calls.filter(call => call[3] === name);

beforeEach(() => {
    mockInvoke.mockReset();
    mockProfile.mockReset();
    mockProfile.mockResolvedValue(PROFILE);
});

describe("checkClaimSources with a company profile", () => {
    it("a claim only the profile states is supported, with the profile named as its source", async () => {
        const claim = "Harbor introduces an importer to bring files in from other tools";
        rag({ [claim]: [] });
        model({
            claims: [claim],
            profile: [{ index: 0, verdict: "supported", line: 4, reason: "The profile says so." }],
        });

        const { claims } = await checkClaimSources({ companyId: 7, message: "post" });

        expect(mockProfile).toHaveBeenCalledWith({ companyId: 7 });
        expect(claims).toEqual([
            {
                claim,
                support: "supported",
                reason: "The profile says so.",
                match: {
                    source: "company-profile",
                    sourceDoc: COMPANY_PROFILE_SOURCE,
                    excerpt: PROFILE[3]!.text.slice(0, 200),
                    relevance: null,
                },
            },
        ]);
        expect(claimNeedsReview(claims[0]!)).toBe(false);
        // No passage was found, so the documents were never asked about.
        expect(callsNamed("claim_judgment")).toHaveLength(0);
    });

    it("shows the profile once, numbered, and every claim, to the profile judgment", async () => {
        rag({});
        model({ claims: ["First claim", "Second claim"] });
        await checkClaimSources({ companyId: 1, message: "post" });

        const [call] = callsNamed("claim_profile_judgment");
        const prompt = (call![2] as Array<{ content: string }>)[1]!.content;
        expect(prompt).toContain("Line 1 (Company name): LaunchStack Dev");
        expect(prompt).toContain(
            "Line 3 (Company description): It is built for small operations teams."
        );
        expect(prompt).toContain("Line 5 (Industry / sector): Software");
        expect(prompt).toContain("Claim 0: First claim\nClaim 1: Second claim");
    });

    it("a claim a document states is supported by that document, as before", async () => {
        const claim = "Harbor ships on 14 December";
        rag({ [claim]: [doc("The Harbor release ships on 14 December to paid workspaces.")] });
        model({
            claims: [claim],
            documents: [{ index: 0, verdict: "supported", reason: "The plan gives the date." }],
            // The profile does not give the date.
            profile: [{ index: 0, verdict: "unsupported", line: 0, reason: "No date." }],
        });

        const { claims } = await checkClaimSources({ companyId: 1, message: "post" });

        expect(claims[0]).toMatchObject({
            support: "supported",
            reason: "The plan gives the date.",
            match: { source: "document", sourceDoc: "Release plan", relevance: 0.81 },
        });
        // The documents were asked the same question as before the profile existed.
        const prompt = (callsNamed("claim_judgment")[0]![2] as Array<{ content: string }>)[1]!
            .content;
        expect(prompt).toBe(
            `Claim 0: ${claim}\n  Passage 0.1: The Harbor release ships on 14 December to paid workspaces.`
        );
    });

    it("a claim both state keeps its document as the source", async () => {
        const claim = "Harbor moves billing to per-seat plans";
        rag({ [claim]: [doc("Billing moves to seat pricing with Harbor.")] });
        model({
            claims: [claim],
            documents: [{ index: 0, verdict: "supported", reason: "Stated." }],
            profile: [{ index: 0, verdict: "supported", line: 4, reason: "Stated." }],
        });
        const { claims } = await checkClaimSources({ companyId: 1, message: "post" });
        expect(claims[0]!.match).toMatchObject({ source: "document", sourceDoc: "Release plan" });
    });

    it("a claim neither the documents nor the profile state stays unsupported", async () => {
        const noPassage = "Harbor turns Macs into private AI inference servers";
        const relatedPassage = "Harbor coordinates staged rollouts for other teams";
        rag({
            [noPassage]: [],
            [relatedPassage]: [doc("The Harbor release rolls out in three waves over ten days.")],
        });
        model({
            claims: [noPassage, relatedPassage],
            documents: [{ index: 1, verdict: "unsupported", reason: "Our own rollout only." }],
            profile: [
                { index: 0, verdict: "unsupported", line: 0, reason: "Not in the profile." },
                { index: 1, verdict: "unsupported", line: 0, reason: "Not in the profile." },
            ],
        });

        const { claims } = await checkClaimSources({ companyId: 1, message: "post" });

        expect(claims.map(c => c.support)).toEqual(["unsupported", "unsupported"]);
        // No passage, so no document judgment: the profile's reason is the one shown.
        expect(claims[0]).toMatchObject({ match: null, reason: "Not in the profile." });
        // The related passage is still what the person is shown.
        expect(claims[1]).toMatchObject({
            reason: "Our own rollout only.",
            match: { source: "document", sourceDoc: "Release plan" },
        });
        expect(claims.every(claimNeedsReview)).toBe(true);
    });

    it("a claim the profile contradicts is not supported, even when a document states it", async () => {
        const fromNowhere = "LaunchStack Dev is built for enterprise procurement teams";
        const fromDocument = "Harbor moves billing to usage-based plans";
        rag({
            [fromNowhere]: [],
            [fromDocument]: [doc("An old plan: Harbor moves billing to usage-based plans.")],
        });
        model({
            claims: [fromNowhere, fromDocument],
            documents: [{ index: 1, verdict: "supported", reason: "The old plan says so." }],
            profile: [
                { index: 0, verdict: "contradicted", line: 3, reason: "Small operations teams." },
                { index: 1, verdict: "contradicted", line: 4, reason: "Per-seat plans." },
            ],
        });

        const { claims } = await checkClaimSources({ companyId: 1, message: "post" });

        expect(claims.map(c => c.support)).toEqual(["contradicted", "contradicted"]);
        expect(claims[0]!.match).toMatchObject({
            source: "company-profile",
            excerpt: "It is built for small operations teams.",
        });
        expect(claims[1]).toMatchObject({
            reason: "Per-seat plans.",
            match: { source: "company-profile", sourceDoc: COMPANY_PROFILE_SOURCE },
        });
        expect(claims.every(claimNeedsReview)).toBe(true);
    });

    it("a document's contradiction is not overruled by the profile", async () => {
        const claim = "We operate in 30 cities";
        rag({ [claim]: [doc("We operate in 12 cities.", "Handbook")] });
        model({
            claims: [claim],
            documents: [{ index: 0, verdict: "contradicted", reason: "The handbook says 12." }],
            profile: [{ index: 0, verdict: "supported", line: 2, reason: "Stated." }],
        });
        const { claims } = await checkClaimSources({ companyId: 1, message: "post" });
        expect(claims[0]).toMatchObject({
            support: "contradicted",
            reason: "The handbook says 12.",
            match: { source: "document", sourceDoc: "Handbook" },
        });
    });

    it("a failed profile judgment never reads as support: unsupported becomes unchecked", async () => {
        const stated = "Harbor ships on 14 December";
        const unstated = "It is built for small operations teams";
        rag({ [stated]: [doc("The Harbor release ships on 14 December.")], [unstated]: [] });
        model({
            claims: [stated, unstated],
            documents: [{ index: 0, verdict: "supported", reason: "Stated." }],
            profile: "throw",
        });

        const { claims } = await checkClaimSources({ companyId: 1, message: "post" });

        // The document's support stands; the other claim is unknown, not "not stated".
        expect(claims.map(c => c.support)).toEqual(["supported", "unchecked"]);
        expect(claims[1]!.match).toBeNull();
        expect(claimNeedsReview(claims[1]!)).toBe(true);
    });

    it("a profile that cannot be read never reads as support, and asks no model about it", async () => {
        const claim = "It is built for small operations teams";
        rag({ [claim]: [] });
        mockProfile.mockRejectedValue(new Error("database offline"));
        model({ claims: [claim] });
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

        const { claims } = await checkClaimSources({ companyId: 1, message: "post" });

        expect(claims[0]).toMatchObject({ support: "unchecked", match: null });
        expect(callsNamed("claim_profile_judgment")).toHaveLength(0);
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });

    it("a workspace whose profile says nothing is checked against documents only, with no second call", async () => {
        const claim = "We have 10,000 customers";
        rag({ [claim]: [doc("We have 800 customers.")] });
        mockProfile.mockResolvedValue([]);
        model({
            claims: [claim],
            documents: [{ index: 0, verdict: "unsupported", reason: "800, not 10,000." }],
        });

        const { claims } = await checkClaimSources({ companyId: 1, message: "post" });

        expect(claims[0]).toMatchObject({ support: "unsupported", reason: "800, not 10,000." });
        expect(mockInvoke.mock.calls.map(call => call[3])).toEqual([
            "claim_list",
            "claim_judgment",
        ]);
    });

    it("takes a profile the caller already holds, and null for documents only", async () => {
        const claim = "We sell to bakeries";
        rag({ [claim]: [] });
        model({
            claims: [claim],
            profile: [{ index: 0, verdict: "supported", line: 1, reason: "Stated." }],
        });

        const given = await checkClaimSources({
            companyId: 1,
            message: "post",
            profile: [{ label: "Markets", text: "Primary markets: bakeries" }],
        });
        expect(given.claims[0]!.match).toMatchObject({
            source: "company-profile",
            excerpt: "Primary markets: bakeries",
        });

        const documentsOnly = await checkClaimSources({
            companyId: 1,
            message: "post",
            profile: null,
        });
        expect(documentsOnly.claims[0]!.support).toBe("unsupported");
        expect(mockProfile).not.toHaveBeenCalled();
    });
});

describe("judgeClaimsAgainstProfile", () => {
    it("a verdict that names no real profile line does not count", async () => {
        mockInvoke.mockResolvedValue({
            result: {
                verdicts: [
                    { index: 0, verdict: "supported", line: 0, reason: "Trust me." },
                    { index: 1, verdict: "supported", line: 99, reason: "Trust me." },
                    { index: 2, verdict: "contradicted", line: -1, reason: "Trust me." },
                    { index: 3, verdict: "supported", line: 5, reason: "  " },
                ],
            },
        });
        const out = await judgeClaimsAgainstProfile(["a", "b", "c", "d"], PROFILE);
        expect(out.map(v => v.verdict)).toEqual([
            "unchecked",
            "unchecked",
            "unchecked",
            "supported",
        ]);
        expect(out[3]).toEqual({ verdict: "supported", line: PROFILE[4], reason: undefined });
    });

    it("a claim the answer skips stays unchecked, and a verdict for no claim is ignored", async () => {
        mockInvoke.mockResolvedValue({
            result: {
                verdicts: [
                    { index: 1, verdict: "unsupported", line: 0, reason: "Not there." },
                    { index: 7, verdict: "supported", line: 1, reason: "No such claim." },
                ],
            },
        });
        const out = await judgeClaimsAgainstProfile(["a", "b"], PROFILE);
        expect(out).toEqual([
            { verdict: "unchecked" },
            { verdict: "unsupported", reason: "Not there." },
        ]);
    });

    it("asks nothing when there is no profile, and knows nothing when it could not be read", async () => {
        expect(await judgeClaimsAgainstProfile(["a"], [])).toEqual([{ verdict: "none" }]);
        expect(await judgeClaimsAgainstProfile(["a"], null)).toEqual([{ verdict: "unchecked" }]);
        expect(mockInvoke).not.toHaveBeenCalled();
    });
});

describe("mergeProfileVerdict", () => {
    const line = PROFILE[2]!;
    const byDocuments = (support: CheckedClaim["support"]): CheckedClaim => ({
        claim: "c",
        support,
        reason: "from the documents",
        match:
            support === "unchecked"
                ? null
                : { source: "document", sourceDoc: "Handbook", excerpt: "…", relevance: 0.9 },
    });

    it.each([
        // documents, profile, merged support, merged source
        ["supported", "supported", "supported", "document"],
        ["supported", "unsupported", "supported", "document"],
        ["supported", "unchecked", "supported", "document"],
        ["supported", "contradicted", "contradicted", "company-profile"],
        ["contradicted", "supported", "contradicted", "document"],
        ["contradicted", "contradicted", "contradicted", "document"],
        ["unsupported", "supported", "supported", "company-profile"],
        ["unsupported", "contradicted", "contradicted", "company-profile"],
        ["unsupported", "unsupported", "unsupported", "document"],
        ["unsupported", "unchecked", "unchecked", "document"],
        ["unsupported", "none", "unsupported", "document"],
        ["unchecked", "supported", "supported", "company-profile"],
        ["unchecked", "unsupported", "unchecked", undefined],
        ["unchecked", "none", "unchecked", undefined],
    ] as const)("documents %s + profile %s = %s", (documents, profile, support, source) => {
        const merged = mergeProfileVerdict(byDocuments(documents), {
            verdict: profile,
            ...(profile === "supported" || profile === "contradicted"
                ? { line, reason: "from the profile" }
                : {}),
        });
        expect(merged.support).toBe(support);
        expect(merged.match?.source).toBe(source);
        expect(merged.reason).toBe(
            source === "company-profile" ? "from the profile" : "from the documents"
        );
    });

    it("a profile verdict with no line to show never decides", () => {
        const merged = mergeProfileVerdict(byDocuments("unsupported"), { verdict: "supported" });
        expect(merged.support).toBe("unsupported");
    });
});
