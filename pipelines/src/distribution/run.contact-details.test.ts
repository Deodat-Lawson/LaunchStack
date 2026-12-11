/**
 * enrichCandidate's fit check after research: what the judge is sent holds no
 * email address or phone number, while the dossier and the claims that are
 * stored still hold them. The database here is in memory and keeps the claims
 * research records, so that the fit check reads them back as it does in a run.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
    Dossier,
    PartnerOrgRecord,
    ProgramRecord,
    RelationshipRecord,
    RunRecord,
} from "./types";

const store = vi.hoisted(() => ({
    /** Claims as insertEvidence stored them. */
    evidence: [] as Array<{ id: number; claim: string; capturedAt: Date }>,
    /** Every setResearchResult call. */
    researched: [] as Array<{ dossier: unknown }>,
    rows: {} as Record<"program" | "run" | "relationship" | "org", unknown>,
}));

vi.mock("@launchstack/tools/company-context", () => ({
    getCompanyIdentity: async () => ({
        data: {
            name: "Seller BV",
            industry: "Logistics software",
            description: "",
            categories: [],
        },
    }),
    buildCompanyKnowledgeContext: async () => "",
    formatCompanyIdentity: () => "Company: Seller BV.",
}));

vi.mock("./db", () => ({
    getProgram: async () => store.rows.program,
    getRun: async () => store.rows.run,
    getRelationship: async () => store.rows.relationship,
    getOrg: async () => store.rows.org,
    insertEvidence: async (row: { claim: string }) => {
        const saved = {
            ...row,
            id: store.evidence.length + 1,
            capturedAt: new Date("2026-11-01T00:00:00Z"),
        };
        store.evidence.push(saved);
        return saved;
    },
    listEvidenceForOrg: async () => store.evidence,
    recordRunResult: async () => undefined,
    touchRun: async () => undefined,
    setResearchResult: async (_id: string, _companyId: bigint, result: { dossier: unknown }) => {
        store.researched.push(result);
        return null;
    },
    updateOrg: async () => undefined,
    addEvent: async () => undefined,
}));

import { enrichCandidate, type DistributionPorts } from "./run";
import { companyText } from "./semantic";

// Made up: a reserved example domain and a number of zeros.
const EMAIL = "someone@example.com";
const PHONE = "+47 000 00 000";

const program = {
    id: "prog-1",
    companyId: 1n,
    createdByUserId: "u1",
    name: "NL fulfilment",
    offering: "Picking robots for fulfilment warehouses",
    categories: ["fulfilment"],
    hsCodes: [],
    targetTerritories: [{ country: "NL" }],
    partnerKinds: ["distributor"],
    constraints: null,
    knownPartnerDomains: [],
    customerDomains: [],
    intent: "partners",
    status: "active",
    createdAt: new Date("2026-10-01T00:00:00Z"),
    updatedAt: null,
} satisfies ProgramRecord;

const run = {
    id: "run-1",
    companyId: 1n,
    programId: "prog-1",
    userId: "u1",
    status: "enriching",
    options: { maxCandidates: 25, mode: "live" },
    plan: null,
    summary: null,
    candidateOrgIds: ["rel-1"],
    creditsUsed: 0,
    errorMessage: null,
    createdAt: new Date("2026-10-01T00:00:00Z"),
    startedAt: new Date("2026-10-01T00:00:00Z"),
    completedAt: null,
    input: null,
    endReason: null,
} satisfies RunRecord;

const org = {
    id: "org-1",
    companyId: 1n,
    resolveKey: "d:example-fulfilment.example",
    name: "Example Fulfilment",
    domain: "example-fulfilment.example",
    country: "NL",
    region: null,
    city: null,
    lat: null,
    lng: null,
    roles: [],
    categories: ["fulfilment"],
    sizeBand: null,
    description: `Fulfilment and warehousing for webshops. Call ${PHONE}.`,
    kgEntityId: null,
    firstSeenRunId: "run-1",
    lastEnrichedAt: null,
    createdAt: new Date("2026-10-01T00:00:00Z"),
    updatedAt: null,
} satisfies PartnerOrgRecord;

const relationship = {
    id: "rel-1",
    companyId: 1n,
    programId: "prog-1",
    orgId: "org-1",
    kind: "distributor",
    territory: { country: "NL" },
    stage: "lead",
    fitScore: null,
    fitRationale: null,
    fitBreakdown: null,
    riskFlags: [],
    screening: null,
    dossier: null,
    ownerUserId: null,
    nextAction: null,
    nextActionAt: null,
    lastActivityAt: null,
    dossierDocumentId: null,
    source: "discovery",
    stageChangedAt: new Date("2026-10-01T00:00:00Z"),
    createdAt: new Date("2026-10-01T00:00:00Z"),
    updatedAt: null,
} satisfies RelationshipRecord;

const ctx = { runId: "run-1", companyId: 1n, programId: "prog-1" };
const seller = {
    companyName: "Seller BV",
    industry: "Logistics software",
    identity: "Company: Seller BV.",
    knowledgeContext: "",
};

type Research = NonNullable<DistributionPorts["profile"]>;
type Asked = Parameters<NonNullable<DistributionPorts["judgeFit"]>>[0];

/** Research that found these claims and wrote this summary, with one risk when given. */
function researchThatFound(found: { summary: string; claims: string[]; risk?: string }): Research {
    return async ports => {
        const ids: number[] = [];
        for (const claim of found.claims)
            ids.push(
                await ports.recordEvidence({
                    kind: "firmographic",
                    claim,
                    sourceUrl: "https://example-fulfilment.example/",
                    quote: claim,
                    confidence: 0.8,
                })
            );
        const cited = [ids[0]!];
        const dossier: Dossier = {
            summary: found.summary,
            roles: ["distributor"],
            brandsCarried: [],
            territories: [{ territory: "Netherlands", evidenceIds: cited }],
            retailCoverage: [],
            certifications: [],
            decisionMakers: [],
            contactChannels: [
                { channel: "email", value: EMAIL, evidenceIds: cited },
                { channel: "phone", value: PHONE, evidenceIds: cited },
            ],
            risks: found.risk ? [{ risk: found.risk, evidenceIds: cited }] : [],
            sizeBand: "unknown",
            openQuestions: [],
        };
        return {
            outcome: { status: "ok", dossier, repaired: false },
            evidence: [],
            fetchedUrls: [],
            turns: 1,
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            playbookHash: "test",
            promptVersion: "test",
        };
    };
}

/** Research one company and hand back everything the fit check was asked. */
async function fitCheckAfter(research: Research): Promise<Asked[]> {
    const asked: Asked[] = [];
    const result = await enrichCandidate(
        ctx,
        {
            model: { respond: vi.fn() },
            fetchPage: vi.fn(),
            searchWeb: null,
            searchPlaces: null,
            tradeData: null,
            compliance: null,
            publishDossier: null,
            debitCredits: null,
            writeRationale: null,
            creditsPerCandidate: 0,
            profile: research,
            judgeFit: async input => {
                asked.push(input);
                return new Map(
                    input.candidates.map(c => [c.id, { fit: true, reason: "Fulfilment." }])
                );
            },
        },
        { relationshipId: relationship.id, profile: seller }
    );
    expect(result.status).toBe("ok");
    return asked;
}

beforeEach(() => {
    store.rows = { program, run, relationship, org };
    store.evidence = [];
    store.researched = [];
});

describe("enrichCandidate's fit check after research", () => {
    it("is sent what research found without its email addresses and phone numbers, which stay in what is stored", async () => {
        const asked = await fitCheckAfter(
            researchThatFound({
                summary: `We store, pick and ship for webshops from Utrecht, call ${PHONE} or write to ${EMAIL} for a quote.`,
                risk: `The only way in is one person's mobile, ${PHONE}.`,
                claims: [
                    `Example Fulfilment publishes a named mailbox: ${EMAIL}.`,
                    `Example Fulfilment describes itself: We store, pick and ship for webshops from Utrecht, call ${PHONE} for a quote.`,
                ],
            })
        );

        // Everything the fit check was handed, not only the company's text.
        expect(asked).toHaveLength(1);
        const sent = JSON.stringify(asked[0]);
        expect(sent).not.toContain(EMAIL);
        expect(sent).not.toContain("@");
        expect(sent).not.toContain("000 00 000");
        expect(sent).not.toContain("+47");
        // What the company does is still there to judge, with a mark where a detail was.
        const text = asked[0]!.candidates[0]!.text;
        expect(text).toContain("Example Fulfilment. Fulfilment and warehousing for webshops.");
        expect(text).toContain("call [phone] or write to [email] for a quote");
        expect(text).toContain("The only way in is one person's mobile, [phone].");
        expect(text).toContain("publishes a named mailbox: [email].");
        expect(text).toContain("We store, pick and ship for webshops from Utrecht");

        // What is stored and shown is what research found, contact details and all.
        expect(store.researched).toHaveLength(1);
        const stored = store.researched[0]!.dossier as Dossier;
        expect(stored.summary).toContain(EMAIL);
        expect(stored.summary).toContain(PHONE);
        expect(stored.risks[0]!.risk).toContain(PHONE);
        expect(stored.contactChannels.map(c => c.value)).toEqual([EMAIL, PHONE]);
        const claims = store.evidence.map(e => e.claim).join(" ");
        expect(claims).toContain(EMAIL);
        expect(claims).toContain(PHONE);
    });

    it("is not sent half an address where the text is cut to length", async () => {
        const summary = "A fulfilment company in Utrecht with a mailbox per team.";
        const claims = Array.from(
            { length: 20 },
            (_, team) => `Team ${team + 1} is reached at ${`${EMAIL} `.repeat(9).trim()}.`
        );
        // As found, the text is cut part-way through an address.
        const found = companyText({
            name: org.name,
            description: org.description,
            extra: [summary, ...claims],
        });
        expect(found).toHaveLength(2_000);
        expect(found).toMatch(/@[a-z.]*$/);
        expect(found.endsWith(EMAIL)).toBe(false);

        const asked = await fitCheckAfter(researchThatFound({ summary, claims }));

        const text = asked[0]!.candidates[0]!.text;
        expect(text).toContain("Team 1 is reached at [email] [email]");
        expect(text).not.toContain("@");
        expect(text).not.toContain("someone");
    });
});
