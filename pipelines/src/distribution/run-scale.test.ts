/**
 * A run of 100 customers, end to end over stand-in providers and an
 * in-memory store: discovery shortlists 100, every one of them is researched
 * (the site first, then the model), five at a time as keyless and live
 * runs do, and the summary
 * counts them all. Nothing leaves the process.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ResolvedOrg } from "@launchstack/tools/org-resolver";
import type { CompanyHit, ReadablePage } from "@launchstack/tools/web-research";

import type { DossierAgentResult } from "./dossier-agent";
import type { PartnerOrgRecord, ProgramRecord, RunRecord, RunSummary } from "./types";

const store = vi.hoisted(() => ({
    orgs: new Map<string, unknown>(),
    relationships: new Map<string, unknown>(),
    evidence: [] as Array<{ orgId: string; id: number }>,
    research: new Map<string, unknown>(),
    summary: null as unknown,
}));

vi.mock("@launchstack/tools/company-context", () => ({
    getCompanyIdentity: async () => ({
        data: { name: "Globot", industry: "Software", description: "", categories: [] },
    }),
    buildCompanyKnowledgeContext: async () => "",
    formatCompanyIdentity: () => "Globot: risk intelligence for ocean freight.",
}));

vi.mock("./db", () => {
    let nextEvidence = 1;
    return {
        getProgram: async () => program,
        getRun: async () => run,
        updateRun: async (_id: string, _c: bigint, patch: { summary?: unknown }) => {
            if (patch.summary) store.summary = patch.summary;
        },
        listExclusions: async () => ({ domains: [], keys: [] }),
        listWonDomains: async () => [],
        upsertOrgs: async ({ orgs }: { orgs: ResolvedOrg[] }) =>
            orgs.map((o, i) => {
                const row = {
                    ...o,
                    id: `org-${i}`,
                    companyId: 1n,
                    kgEntityId: 1,
                    lat: null,
                    lng: null,
                    sizeBand: null,
                    firstSeenRunId: "run-1",
                    lastEnrichedAt: null,
                    createdAt: new Date(),
                    updatedAt: null,
                };
                store.orgs.set(row.id, row);
                return row;
            }),
        findKnownOrgEntity: async () => null,
        updateOrg: async () => undefined,
        upsertCandidateRelationships: async ({
            items,
        }: {
            items: Array<{ orgId: string; kind: string; territory: unknown }>;
        }) =>
            items.map((item, i) => {
                const row = {
                    id: `rel-${i}`,
                    companyId: 1n,
                    programId: "prog-1",
                    stage: "lead",
                    ...item,
                };
                store.relationships.set(row.id, row);
                return row;
            }),
        getRelationship: async (id: string) => store.relationships.get(id) ?? null,
        getOrg: async (id: string) => store.orgs.get(id) ?? null,
        insertEvidence: async (e: { orgId: string }) => {
            const row = { ...e, id: nextEvidence++, capturedAt: new Date() };
            store.evidence.push(row);
            return row;
        },
        listEvidenceForOrg: async (_c: bigint, orgId: string) =>
            store.evidence.filter(e => e.orgId === orgId),
        setResearchResult: async (id: string, _c: bigint, result: unknown) => {
            store.research.set(id, result);
        },
        addEvent: async () => undefined,
        updateRelationship: async () => undefined,
        addRunCredits: async () => undefined,
        listOrgsMissingPictures: async () => [],
    };
});

import { runDistributionPipeline, type DistributionPorts } from "./run";

const program = {
    id: "prog-1",
    companyId: 1n,
    createdByUserId: "u1",
    name: "Shipping lines worldwide",
    offering: "Risk intelligence for container shipping",
    categories: ["container shipping lines"],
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
} satisfies ProgramRecord;

const run = {
    id: "run-1",
    companyId: 1n,
    programId: "prog-1",
    userId: "u1",
    status: "queued",
    options: { maxCandidates: 100, mode: "live" },
    plan: null,
    summary: null,
    candidateOrgIds: null,
    creditsUsed: 0,
    errorMessage: null,
    createdAt: new Date(),
    startedAt: null,
    completedAt: null,
} satisfies RunRecord;

const lines: CompanyHit[] = Array.from({ length: 140 }, (_, i) => ({
    title: `Line ${i} Shipping`,
    url: `https://line-${i}.example/`,
    domain: `line-${i}.example`,
    description: `Line ${i} Shipping operates container shipping lines. Headquartered in Oslo, Norway.`,
}));

const home = (url: string): ReadablePage => ({
    url,
    finalUrl: url,
    status: 200,
    contentType: "text/html",
    title: "Shipping line",
    // Long enough to count as a readable page (the reader skips under 120 characters).
    text: `We are a container shipping line with 300 employees, running feeder and deep-sea services between Asia and Northern Europe. Contact chartering@${new URL(url).hostname}.`,
    links: [],
    truncated: false,
    fetchedAt: new Date().toISOString(),
});

beforeEach(() => {
    store.orgs.clear();
    store.relationships.clear();
    store.evidence = [];
    store.research.clear();
    store.summary = null;
});

describe("a run of 100 customers", () => {
    it("researches all 100, five at a time, and counts them", async () => {
        let active = 0;
        let peak = 0;
        const ports: DistributionPorts = {
            model: { respond: vi.fn() },
            fetchPage: async url =>
                new URL(url).pathname === "/" ? home(url) : { ...home(url), status: 404 },
            searchWeb: null,
            searchCompanies: async () => lines,
            describeCompanies: async () => [],
            searchPlaces: null,
            tradeData: null,
            compliance: null,
            publishDossier: null,
            debitCredits: null,
            writeRationale: null,
            creditsPerCandidate: 0,
            plan: async () => ({
                plan: {
                    adjacentBrands: [],
                    strategy: "",
                    queries: [
                        {
                            kind: "web",
                            territory: { country: "NO" },
                            partnerKind: "customer",
                            query: "container shipping lines in Norway",
                            label: "company",
                            rationale: "r",
                        },
                    ],
                },
                playbookHash: "test",
            }),
            // Research as the default ports run it: the site, then a model
            // that here runs out of budget every time.
            profile: async (researchPorts, input) => {
                active += 1;
                peak = Math.max(peak, active);
                try {
                    const { researchSiteFirst } = await import("./research");
                    const out = await researchSiteFirst(researchPorts, input, {
                        agent: async (_p, agentInput): Promise<DossierAgentResult> => {
                            expect(agentInput.prior?.pages).toHaveLength(1);
                            await new Promise(resolve => setTimeout(resolve, 2));
                            return {
                                outcome: {
                                    status: "budget_exhausted",
                                    dossier: null,
                                    reason: "tokens",
                                },
                                evidence: [],
                                fetchedUrls: [],
                                turns: 10,
                                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
                                playbookHash: "h",
                                promptVersion: "v",
                            };
                        },
                    });
                    return out;
                } finally {
                    active -= 1;
                }
            },
            domainExists: async () => true,
            enrichConcurrency: 5,
        };

        const summary = await runDistributionPipeline(
            { runId: "run-1", companyId: 1n, programId: "prog-1" },
            ports
        );

        expect(summary.shortlisted).toBe(100);
        expect(summary.enriched).toBe(100);
        expect(summary.budgetExhausted).toBe(0);
        expect(peak).toBe(5);
        expect((store.summary as RunSummary).enriched).toBe(100);
        // Every company kept its site's mailbox although the model came back empty.
        const withMail = [...store.research.values()].filter(
            r =>
                ((r as { dossier: { contactChannels: unknown[] } | null }).dossier?.contactChannels
                    .length ?? 0) > 0
        );
        expect(withMail).toHaveLength(100);
        const org = store.orgs.get("org-0") as PartnerOrgRecord;
        expect(org.country).toBe("NO");
    });
});
