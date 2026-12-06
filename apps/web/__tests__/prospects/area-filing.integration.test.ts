/**
 * A run files a company under the area its own listing names, against a real
 * database: a segment with two areas in one country, the area each
 * relationship is stored with, what the fit check after research is asked
 * about each company, the key its verdict is kept under, and a lead an earlier
 * run filed, which keeps its area. No model and no network: company search,
 * the fit check and research are stand-ins. Gated like the other integration
 * suites.
 */
import { eq } from "drizzle-orm";

import { configureDatabase } from "@launchstack/store/client";
import { company } from "@launchstack/store/schema";
import {
    enrichCandidate,
    prepareRun,
    segmentKey,
    type DistributionPorts,
} from "@launchstack/pipelines/distribution";
import {
    createProgram,
    createRun,
    listFitExamples,
    listPartners,
} from "@launchstack/pipelines/distribution/db";
import {
    distributionFitVerdicts,
    partnerRelationships,
} from "@launchstack/pipelines/distribution/schema";
import type { CompanyHit } from "@launchstack/tools/web-research";

import { createFounderWeeklyReviewTestDatabase } from "../founderWeeklyReview/testDb";

jest.mock("~/env", () => ({ env: { server: {}, client: {} } }));
jest.mock("@launchstack/tools/company-context", () => ({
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

const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

const oslo = { country: "NO", region: "Oslo" };
const bergen = { country: "NO", region: "Bergen" };
/** Every area of the segment, as a fit check names them. */
const EVERY_AREA = "Oslo, Norway; Bergen, Norway";

const hit = (domain: string, title: string, description: string): CompanyHit => ({
    title,
    url: `https://${domain}/`,
    domain,
    description,
});

/** What each area's search returns. `tag` keeps one test's companies apart from another's. */
function found(tag: string) {
    return (query: string): CompanyHit[] =>
        query.endsWith("Oslo")
            ? [
                  hit(
                      `${tag}-oslo-fulfilment.example`,
                      `${tag} Oslo Fulfilment AS`,
                      "Fulfilment and warehousing for webshops in Oslo."
                  ),
                  // A Bergen company the Oslo search returned: only its description says so.
                  hit(
                      `${tag}-vestland-fulfilment.example`,
                      `${tag} Vestland Fulfilment AS`,
                      "Fulfilment and warehousing for webshops in Bergen."
                  ),
              ]
            : [
                  hit(
                      `${tag}-bergen-fulfilment.example`,
                      `${tag} Bergen Fulfilment AS`,
                      "Fulfilment and warehousing for webshops in Bergen."
                  ),
                  // Says nothing about where it is.
                  hit(
                      `${tag}-silent-fulfilment.example`,
                      `${tag} Silent Fulfilment AS`,
                      "Fulfilment and warehousing for webshops."
                  ),
              ];
}

/**
 * Company search per area, a fit check that remembers what it was asked and
 * turns away the named companies, and research that reads nothing.
 */
function ports(
    companies: (query: string) => CompanyHit[],
    asked: Array<{ where: string; names: string[] }>,
    ruledOut: string[] = []
): DistributionPorts {
    return {
        model: { respond: jest.fn() } as unknown as DistributionPorts["model"],
        fetchPage: jest.fn(),
        searchWeb: async () => {
            throw new Error("discovery must use company search when it is configured");
        },
        searchCompanies: async query =>
            query.startsWith("Companies similar to") ? [] : companies(query),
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
                queries: [oslo, bergen].map(territory => ({
                    kind: "web" as const,
                    territory,
                    partnerKind: "distributor" as const,
                    query: `fulfilment warehouses ${territory.region}`,
                    label: "directory",
                    rationale: "r",
                })),
            },
            playbookHash: "test",
        }),
        judgeFit: async ({ where, candidates }) => {
            asked.push({ where, names: candidates.map(c => c.name) });
            return new Map(
                candidates.map(c => [
                    c.id,
                    ruledOut.includes(c.name)
                        ? { fit: false, reason: "Closed last year." }
                        : { fit: true, reason: "Fulfilment." },
                ])
            );
        },
        profile: async () => ({
            outcome: { status: "gate_failed", dossier: null, errors: [] },
            evidence: [],
            fetchedUrls: [],
            turns: 0,
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            playbookHash: "test",
            promptVersion: "test",
        }),
    };
}

describeDb("filing a company under one of a segment's areas", () => {
    jest.setTimeout(120_000);

    let testDb: Awaited<ReturnType<typeof createFounderWeeklyReviewTestDatabase>>;
    let companyId: bigint;

    const newProgram = (name: string) =>
        createProgram({
            companyId,
            userId: "u1",
            input: {
                name,
                offering: "Picking robots for fulfilment warehouses",
                categories: ["fulfilment"],
                hsCodes: [],
                targetTerritories: [oslo, bergen],
                partnerKinds: ["distributor"],
                constraints: null,
                knownPartnerDomains: [],
                customerDomains: [],
                intent: "partners",
            },
        });
    const newRun = (programId: string) =>
        createRun({
            companyId,
            programId,
            userId: "u1",
            options: { maxCandidates: 25, mode: "live" },
        });
    /** The stored area of each company's relationship, by company name. */
    const filedAreas = async (programId: string) =>
        Object.fromEntries(
            (await listPartners(companyId, { programId })).map(item => [
                item.org.name,
                item.relationship.territory,
            ])
        );

    beforeAll(async () => {
        testDb = await createFounderWeeklyReviewTestDatabase();
        configureDatabase(testDb.db);
        const [row] = await testDb.db
            .insert(company)
            .values({ name: "Seller BV", numberOfEmployees: "5" })
            .returning();
        companyId = BigInt(row!.id);
    }, 120_000);

    afterAll(async () => {
        await testDb?.close();
    });

    it("stores each company under the area its listing names, and asks research's fit check about every area of the run", async () => {
        const program = await newProgram("Two areas");
        const run = await newRun(program.id);
        const ctx = { runId: run.id, companyId, programId: program.id };
        const asked: Array<{ where: string; names: string[] }> = [];
        const prepared = await prepareRun(ctx, ports(found("First"), asked));

        // The listings are judged against both areas at once.
        expect(asked.map(a => a.where)).toEqual([EVERY_AREA]);
        expect(await filedAreas(program.id)).toEqual({
            "First Oslo Fulfilment AS": oslo,
            "First Bergen Fulfilment AS": bergen,
            // Found by the Oslo search; its description names Bergen.
            "First Vestland Fulfilment AS": bergen,
            // Names no area: kept under the first one, as before.
            "First Silent Fulfilment AS": oslo,
        });

        // Research rules out two of them.
        asked.length = 0;
        const research = ports(found("First"), asked, [
            "First Oslo Fulfilment AS",
            "First Silent Fulfilment AS",
        ]);
        for (const relationshipId of prepared.candidateRelationshipIds)
            await enrichCandidate(ctx, research, { relationshipId, profile: prepared.profile });
        // What research found is judged against every area of the run, as the listings were.
        expect(Object.fromEntries(asked.map(a => [a.names[0], a.where]))).toEqual({
            "First Oslo Fulfilment AS": EVERY_AREA,
            "First Bergen Fulfilment AS": EVERY_AREA,
            "First Vestland Fulfilment AS": EVERY_AREA,
            "First Silent Fulfilment AS": EVERY_AREA,
        });

        // That is the run's own question, so each verdict is kept under the run's key, yes or no,
        const runKey = segmentKey(program, run.options);
        const kept = await testDb.db
            .select()
            .from(distributionFitVerdicts)
            .where(eq(distributionFitVerdicts.programId, program.id));
        expect(
            Object.fromEntries(kept.map(row => [row.name, [row.basis, row.fit, row.segmentKey]]))
        ).toEqual({
            "First Oslo Fulfilment AS": ["research", false, runKey],
            "First Bergen Fulfilment AS": ["research", true, runKey],
            "First Vestland Fulfilment AS": ["research", true, runKey],
            "First Silent Fulfilment AS": ["research", false, runKey],
        });
        // and the next run of the segment starts from research's no's as well as its yes's.
        const partners = await listPartners(companyId, { programId: program.id });
        const nameOf = new Map(partners.map(item => [item.org.resolveKey, item.org.name]));
        const known = await listFitExamples({
            companyId,
            programId: program.id,
            segmentKey: runKey,
        });
        expect(
            Object.fromEntries(known.map(e => [nameOf.get(e.resolveKey), `${e.source}:${e.good}`]))
        ).toEqual({
            "First Oslo Fulfilment AS": "research:false",
            "First Bergen Fulfilment AS": "research:true",
            "First Vestland Fulfilment AS": "research:true",
            "First Silent Fulfilment AS": "research:false",
        });

        // The score has the Bergen company inside the segment's area: full marks, no flag.
        const inBergen = partners.find(item => item.org.name === "First Bergen Fulfilment AS")!;
        expect(inBergen.relationship.fitBreakdown?.territoryMatch).toBe(20);
        expect(inBergen.relationship.riskFlags).not.toContain("outside the segment's area");
    });

    it("leaves a lead an earlier run filed where it was, and asks about every area of the run for it", async () => {
        const program = await newProgram("Earlier lead");
        const first = await newRun(program.id);
        await prepareRun(
            { runId: first.id, companyId, programId: program.id },
            ports(found("Earlier"), [])
        );
        // As a run filed it before listings were read for their area: under the first one.
        const lead = (await listPartners(companyId, { programId: program.id })).find(
            item => item.org.name === "Earlier Bergen Fulfilment AS"
        )!;
        expect(lead.relationship.territory).toEqual(bergen);
        await testDb.db
            .update(partnerRelationships)
            .set({ territory: oslo })
            .where(eq(partnerRelationships.id, lead.relationship.id));

        const second = await newRun(program.id);
        const ctx = { runId: second.id, companyId, programId: program.id };
        const asked: Array<{ where: string; names: string[] }> = [];
        const prepared = await prepareRun(ctx, ports(found("Earlier"), asked));
        expect(prepared.candidateRelationshipIds).toContain(lead.relationship.id);
        // The run does not file an existing relationship again.
        expect((await filedAreas(program.id))["Earlier Bergen Fulfilment AS"]).toEqual(oslo);

        asked.length = 0;
        await enrichCandidate(ctx, ports(found("Earlier"), asked), {
            relationshipId: lead.relationship.id,
            profile: prepared.profile,
        });
        // Not "in Oslo?": the check names every area of the run.
        expect(asked).toEqual([{ where: EVERY_AREA, names: ["Earlier Bergen Fulfilment AS"] }]);
    });
});
