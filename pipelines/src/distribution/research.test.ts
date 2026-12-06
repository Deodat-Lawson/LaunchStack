import { describe, expect, it } from "vitest";

import type { ReadablePage } from "@launchstack/tools/web-research";

import type {
    DossierAgentInput,
    DossierAgentPorts,
    DossierAgentResult,
    RecordedEvidence,
} from "./dossier-agent";
import { mergeDossiers, researchSiteFirst } from "./research";
import type { Dossier, PartnerOrgRecord, ProgramRecord } from "./types";

const program = {
    id: "p1",
    companyId: 1n,
    createdByUserId: "u",
    name: "Shipping lines",
    offering: "Risk intelligence for ocean freight",
    categories: ["shipping lines"],
    hsCodes: [],
    targetTerritories: [],
    partnerKinds: ["customer"],
    constraints: null,
    knownPartnerDomains: [],
    customerDomains: [],
    intent: "partners",
    status: "active",
    createdAt: new Date(),
    updatedAt: null,
} as ProgramRecord;

const org = {
    id: "o1",
    companyId: 1n,
    resolveKey: "d:line.example",
    name: "Line Shipping AS",
    domain: "line.example",
    country: "NO",
    region: null,
    city: null,
    lat: null,
    lng: null,
    roles: [],
    categories: [],
    sizeBand: null,
    description: null,
    kgEntityId: null,
    firstSeenRunId: null,
    lastEnrichedAt: null,
    createdAt: new Date(),
    updatedAt: null,
} as PartnerOrgRecord;

const HOME =
    "Line Shipping AS is a Norwegian ship owner and operator of 40 product tankers trading worldwide. Our team of 120 employees works from Oslo. Contact us at chartering@line.example or info@line.example.";

function page(url: string, text = HOME): ReadablePage {
    return {
        url,
        finalUrl: url,
        status: 200,
        contentType: "text/html",
        title: "Line Shipping",
        text,
        links: [],
        truncated: false,
        fetchedAt: new Date().toISOString(),
    };
}

function ports(): DossierAgentPorts & { recorded: RecordedEvidence[] } {
    const recorded: RecordedEvidence[] = [];
    let next = 1;
    return {
        recorded,
        model: { respond: async () => ({ text: "", toolCalls: [] }) },
        // The home page reads; every other page is not there.
        fetchPage: async url => (url === "https://line.example/" ? page(url) : page(url, "")),
        searchWeb: null,
        searchPlaces: null,
        tradeData: null,
        recordEvidence: async e => {
            const id = next++;
            recorded.push({ id, ...e });
            return id;
        },
    };
}

const input: DossierAgentInput = {
    program,
    sellerSummary: "Globot",
    org,
    kind: "customer",
    territory: { country: "NO" },
    seedUrls: ["https://line.example/"],
    hsCodes: [],
};

const emptyUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

function agentResult(outcome: DossierAgentResult["outcome"], evidence: RecordedEvidence[] = []) {
    return {
        outcome,
        evidence,
        fetchedUrls: [],
        turns: 10,
        usage: { inputTokens: 60_000, outputTokens: 900, totalTokens: 60_900 },
        modelId: "model",
        playbookHash: "h",
        promptVersion: "v",
    } satisfies DossierAgentResult;
}

describe("research: the site first, then the model", () => {
    it("keeps what the site says when the model runs out of budget", async () => {
        let given: DossierAgentInput | null = null;
        const result = await researchSiteFirst(ports(), input, {
            agent: async (_ports, agentInput) => {
                given = agentInput;
                return agentResult({ status: "budget_exhausted", dossier: null, reason: "tokens" });
            },
        });

        expect(result.outcome.status).toBe("ok");
        const dossier = (result.outcome as { dossier: Dossier }).dossier;
        expect(dossier.contactChannels.map(c => c.value).sort()).toEqual([
            "chartering@line.example",
            "info@line.example",
        ]);
        expect(dossier.openQuestions[0]).toMatch(/ran out of budget/);
        // The tokens were spent, so they count.
        expect(result.usage.totalTokens).toBe(60_900);
        // The agent was handed the pages and the facts already recorded.
        expect(given!.prior!.pages).toHaveLength(1);
        expect(given!.prior!.evidence.length).toBeGreaterThan(0);
    });

    it("keeps what the site says when the model errors", async () => {
        const result = await researchSiteFirst(ports(), input, {
            agent: async () => {
                throw new Error("model provider 500");
            },
        });
        expect(result.outcome.status).toBe("ok");
        expect((result.outcome as { dossier: Dossier }).dossier.openQuestions[0]).toMatch(
            /could not run/
        );
    });

    it("adds the site's mailboxes to the model's dossier", async () => {
        const p = ports();
        const result = await researchSiteFirst(p, input, {
            agent: async (_ports, agentInput) => {
                const evidence = [...agentInput.prior!.evidence];
                const description = evidence.find(e => e.kind === "firmographic")!;
                return agentResult(
                    {
                        status: "ok",
                        repaired: false,
                        dossier: {
                            summary:
                                "Line Shipping operates 40 product tankers worldwide and would need voyage risk monitoring.",
                            roles: ["customer"],
                            brandsCarried: [],
                            territories: [],
                            retailCoverage: [],
                            certifications: [],
                            decisionMakers: [
                                { title: "Head of Chartering", evidenceIds: [description.id] },
                            ],
                            contactChannels: [
                                {
                                    channel: "email",
                                    value: "INFO@line.example",
                                    evidenceIds: [description.id],
                                },
                            ],
                            risks: [],
                            sizeBand: "unknown",
                            openQuestions: [],
                        },
                    },
                    evidence
                );
            },
        });

        expect(result.outcome.status).toBe("ok");
        const dossier = (result.outcome as { dossier: Dossier }).dossier;
        expect(dossier.roles).toContain("customer");
        expect(dossier.decisionMakers[0]!.title).toBe("Head of Chartering");
        // One info mailbox (case does not make it a second), plus chartering from the site.
        expect(dossier.contactChannels.map(c => c.value.toLowerCase()).sort()).toEqual([
            "chartering@line.example",
            "info@line.example",
        ]);
        // The site said 120 employees; the model did not say.
        expect(dossier.sizeBand).not.toBe("unknown");
    });

    it("merges without repeating what both found", () => {
        const base: Dossier = {
            summary: "x".repeat(50),
            roles: ["customer"],
            brandsCarried: [],
            territories: [{ territory: "Norway", evidenceIds: [1] }],
            retailCoverage: [],
            certifications: [],
            decisionMakers: [],
            contactChannels: [{ channel: "email", value: "a@b.example", evidenceIds: [1] }],
            risks: [],
            sizeBand: "large",
            openQuestions: [],
        };
        const site: Dossier = {
            ...base,
            roles: ["supplier"],
            territories: [
                { territory: "norway", evidenceIds: [2] },
                { territory: "Greece", evidenceIds: [3] },
            ],
            contactChannels: [{ channel: "email", value: "c@b.example", evidenceIds: [4] }],
            sizeBand: "small",
        };
        const merged = mergeDossiers(base, site);
        expect(merged.roles).toEqual(["customer", "supplier"]);
        expect(merged.territories.map(t => t.territory)).toEqual(["Norway", "Greece"]);
        expect(merged.contactChannels).toHaveLength(2);
        expect(merged.sizeBand).toBe("large");
        expect(emptyUsage.totalTokens).toBe(0);
    });
});
