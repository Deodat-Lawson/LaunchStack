/**
 * What is known about who fits a segment is kept between runs, against a real
 * database: the fit check's verdicts (one row per company, research outranks
 * a later look at the listing), people's own decisions read from the stage of
 * the deal, a second run of a segment that starts from what the first one
 * learned, research's narrower no on a segment with two kinds of buyer, and a
 * segment whose area moved, which starts the fit check's verdicts afresh.
 *
 * And a kept verdict as the answer: a later run of the same segment asks the
 * fit check only about companies it has no standing verdict on (ninety days
 * for a verdict on an unchanged listing and for research's yes; research's no
 * stands).
 * Gated like the other integration suites.
 */
import { and, eq } from "drizzle-orm";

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
    importPartners,
    listFitExamples,
    listKeptVerdicts,
    listPartners,
    saveFitVerdicts,
    transitionStage,
    updateProgram,
} from "@launchstack/pipelines/distribution/db";
import { distributionFitVerdicts } from "@launchstack/pipelines/distribution/schema";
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

/**
 * A deterministic stand-in for an embedding model, as the pipeline's own tests
 * use (its semantic.fixture): each word is hashed into one of 512 dimensions,
 * so texts that share words point the same way.
 */
const STOP = new Set(["a", "an", "and", "the", "of", "for", "in", "to", "that", "this", "would"]);
const fakeEmbed: NonNullable<DistributionPorts["embed"]> = async texts =>
    texts.map(text => {
        const vector = new Array<number>(512).fill(0);
        for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
            if (raw.length < 2 || STOP.has(raw)) continue;
            const word = raw.replace(/(ies|es|s)$/, "");
            let hash = 2166136261;
            for (let i = 0; i < word.length; i++) {
                hash ^= word.charCodeAt(i);
                hash = Math.imul(hash, 16777619);
            }
            vector[Math.abs(hash) % 512]! += 1;
        }
        // Any two business descriptions share a little, as with a real model.
        vector[0]! += 1;
        return vector;
    });

// Two kinds of company. More of the brief's own words sit in the agencies'
// listings, so the fixed ranking puts every agency first; only the warehouse
// operators would buy picking robots.
const AGENCY =
    "Picking robots and fulfilment warehouses: software consultancy and marketing agency for webshops.";
const OPERATOR = "Fulfilment warehouses operator: picking, storage and shipping for webshops.";
const isOperator = (name: string): boolean => name.includes("Operator");

function pool(tag: string, each = 30): CompanyHit[] {
    const hit = (domain: string, title: string, description: string): CompanyHit => ({
        title,
        url: `https://${domain}/`,
        domain,
        description,
    });
    return [
        ...Array.from({ length: each }, (_, i) =>
            hit(`${tag}-agency-${i}.example`, `${tag} Agency ${i}`, AGENCY)
        ),
        ...Array.from({ length: each }, (_, i) =>
            hit(`${tag}-operator-${i}.example`, `${tag} Operator ${i}`, OPERATOR)
        ),
    ];
}

function ports(companies: CompanyHit[], rounds: string[][]): DistributionPorts {
    return {
        model: { respond: jest.fn() } as unknown as DistributionPorts["model"],
        fetchPage: jest.fn(),
        searchWeb: async () => {
            throw new Error("discovery must use company search when it is configured");
        },
        searchCompanies: async query => (query.startsWith("Companies similar to") ? [] : companies),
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
                        territory: { country: "NL" },
                        partnerKind: "distributor",
                        query: "fulfilment warehouses Netherlands",
                        label: "directory",
                        rationale: "r",
                    },
                ],
            },
            playbookHash: "test",
        }),
        embed: fakeEmbed,
        judgeFit: async ({ candidates }) => {
            rounds.push(candidates.map(c => c.name));
            return new Map(
                candidates.map(c => [
                    c.id,
                    isOperator(c.name)
                        ? { fit: true, reason: "Runs a warehouse." }
                        : { fit: false, reason: "An agency." },
                ])
            );
        },
    };
}

describeDb("fit verdicts between runs", () => {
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
                targetTerritories: [{ country: "NL" }],
                partnerKinds: ["distributor"],
                constraints: null,
                knownPartnerDomains: [],
                customerDomains: [],
                intent: "partners",
            },
        });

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

    it("keeps one verdict per company, and research outranks a later look at the listing", async () => {
        const program = await newProgram("Verdict rows");
        const key = segmentKey(program);
        const verdict = (name: string, fit: boolean) => ({
            resolveKey: `d:${name}.example`,
            name,
            text: `${name}. ${fit ? OPERATOR : AGENCY}`,
            fit,
            reason: fit ? "Runs a warehouse." : "An agency.",
        });
        const save = (
            basis: "listing" | "research",
            segment: string,
            ...verdicts: ReturnType<typeof verdict>[]
        ) =>
            saveFitVerdicts({
                companyId,
                programId: program.id,
                runId: null,
                basis,
                segmentKey: segment,
                verdicts,
            });
        const examples = async (segment = key) =>
            Object.fromEntries(
                (
                    await listFitExamples({ companyId, programId: program.id, segmentKey: segment })
                ).map(e => [e.resolveKey, `${e.source}:${e.good}`])
            );

        await save("listing", key, verdict("a", true), verdict("b", false), verdict("c", true));
        expect(await examples()).toEqual({
            "d:a.example": "listing:true",
            "d:b.example": "listing:false",
            "d:c.example": "listing:true",
        });

        // Research rules one of them out; a later run's look at the same listing does not undo that.
        await save("research", key, verdict("a", false));
        await save("listing", key, verdict("a", true), verdict("b", true));
        expect(await examples()).toEqual({
            "d:a.example": "research:false",
            "d:b.example": "listing:true",
            "d:c.example": "listing:true",
        });
        const rows = await testDb.db
            .select()
            .from(distributionFitVerdicts)
            .where(eq(distributionFitVerdicts.programId, program.id));
        expect(rows).toHaveLength(3);

        // The segment is rewritten: verdicts on the old wording are not what a run starts from,
        // and a verdict under the new wording replaces even a research one.
        const rewritten = segmentKey({
            ...program,
            offering: "Shelving for fulfilment warehouses",
        });
        expect(rewritten).not.toBe(key);
        expect(await examples(rewritten)).toEqual({});
        await save("listing", rewritten, verdict("a", true));
        expect(await examples(rewritten)).toEqual({ "d:a.example": "listing:true" });
        expect(await examples()).toEqual({
            "d:b.example": "listing:true",
            "d:c.example": "listing:true",
        });
    });

    it("starts the second run of a segment from the first run's verdicts and from people's decisions", async () => {
        const program = await newProgram("Two runs");
        const key = segmentKey(program);
        const start = async (companies: CompanyHit[]) => {
            const run = await createRun({
                companyId,
                programId: program.id,
                userId: "u1",
                options: { maxCandidates: 25, mode: "live" },
            });
            const rounds: string[][] = [];
            const prepared = await prepareRun(
                { runId: run.id, companyId, programId: program.id },
                ports(companies, rounds)
            );
            return { run, rounds, prepared };
        };

        // Run 1 knows nothing: it learns what fits from its own fit checks.
        const first = await start(pool("First"));
        expect(first.prepared.fitCheck).toMatchObject({ learning: true, startedFrom: 0 });
        const firstAsked = first.rounds.flat();
        const stored = await testDb.db
            .select()
            .from(distributionFitVerdicts)
            .where(eq(distributionFitVerdicts.programId, program.id));
        expect(stored).toHaveLength(firstAsked.length);
        expect(stored.every(row => row.fit === isOperator(row.name))).toBe(true);
        expect(stored.every(row => row.basis === "listing" && row.runId === first.run.id)).toBe(
            true
        );
        expect(stored.every(row => row.segmentKey === key)).toBe(true);

        // A person's decisions: one shortlisted operator is not a fit after all, one is
        // qualified, and a customer won elsewhere is imported.
        const leads = await listPartners(companyId, { programId: program.id });
        expect(leads.length).toBeGreaterThanOrEqual(25);
        const [notAFit, qualified] = leads;
        await transitionStage({
            companyId,
            relationshipId: notAFit!.relationship.id,
            to: "lost",
            actorUserId: "u1",
        });
        await transitionStage({
            companyId,
            relationshipId: qualified!.relationship.id,
            to: "qualified",
            actorUserId: "u1",
        });
        await importPartners({
            companyId,
            programId: program.id,
            userId: "u1",
            rows: [
                {
                    name: "Won Operator",
                    domain: "won-operator.example",
                    kind: "distributor",
                    stage: "won",
                },
            ],
        });
        const examples = await listFitExamples({
            companyId,
            programId: program.id,
            segmentKey: key,
        });
        const by = new Map(examples.map(e => [e.resolveKey, e]));
        expect(by.get(notAFit!.org.resolveKey)).toMatchObject({ source: "person", good: false });
        expect(by.get(qualified!.org.resolveKey)).toMatchObject({ source: "person", good: true });
        expect(by.get("d:won-operator.example")).toMatchObject({ source: "person", good: true });
        // One verdict per company: the person's replaces the fit check's.
        expect(examples).toHaveLength(firstAsked.length + 1);

        // Run 2 meets sixty companies it has never seen, and already knows which kind fits.
        const second = await start(pool("Second"));
        expect(second.prepared.fitCheck).toMatchObject({
            learning: true,
            startedFrom: firstAsked.length + 1,
        });
        const agencies = (asked: string[]) => asked.filter(name => !isOperator(name)).length;
        expect(agencies(second.rounds.flat())).toBeLessThan(agencies(firstAsked));
        expect(second.rounds[0]!.filter(isOperator).length).toBeGreaterThanOrEqual(8);
        expect(second.prepared.fitCheck!.checked).toBeLessThanOrEqual(
            first.prepared.fitCheck!.checked
        );
        expect(second.prepared.candidateRelationshipIds).toHaveLength(25);
    });

    it("keeps what research found about a company over the look at its listing", async () => {
        const program = await newProgram("Researched");
        const run = await createRun({
            companyId,
            programId: program.id,
            userId: "u1",
            options: { maxCandidates: 25, mode: "live" },
        });
        const ctx = { runId: run.id, companyId, programId: program.id };
        const prepared = await prepareRun(ctx, ports(pool("Researched"), []));
        const key = segmentKey(program, run.options);

        // The first shortlisted company: the listing said it fits.
        const relationshipId = prepared.candidateRelationshipIds[0]!;
        const partner = (await listPartners(companyId, { programId: program.id })).find(
            item => item.relationship.id === relationshipId
        )!;
        const rowOf = async () => {
            const rows = await testDb.db
                .select()
                .from(distributionFitVerdicts)
                .where(eq(distributionFitVerdicts.programId, program.id));
            return rows.find(row => row.resolveKey === partner.org.resolveKey)!;
        };
        expect(await rowOf()).toMatchObject({ basis: "listing", fit: true, segmentKey: key });

        // Research finds nothing to cite; the fit check on what it found says no.
        const asked: string[] = [];
        await enrichCandidate(
            ctx,
            {
                ...ports([], []),
                profile: async () => ({
                    outcome: { status: "gate_failed", dossier: null, errors: [] },
                    evidence: [],
                    fetchedUrls: [],
                    turns: 0,
                    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
                    playbookHash: "test",
                    promptVersion: "test",
                }),
                judgeFit: async ({ candidates }) => {
                    asked.push(...candidates.map(c => c.name));
                    return new Map(
                        candidates.map(c => [c.id, { fit: false, reason: "Closed last year." }])
                    );
                },
            },
            { relationshipId, profile: prepared.profile }
        );
        expect(asked).toEqual([partner.org.name]);
        expect(await rowOf()).toMatchObject({
            basis: "research",
            fit: false,
            reason: "Closed last year.",
            segmentKey: key,
            runId: run.id,
        });

        // The next run reads the listing again and likes it; research still stands.
        const next = await createRun({
            companyId,
            programId: program.id,
            userId: "u1",
            options: { maxCandidates: 25, mode: "live" },
        });
        await saveFitVerdicts({
            companyId,
            programId: program.id,
            runId: next.id,
            basis: "listing",
            segmentKey: key,
            verdicts: [
                {
                    resolveKey: partner.org.resolveKey,
                    name: partner.org.name,
                    text: `${partner.org.name}. ${OPERATOR}`,
                    fit: true,
                    reason: "Runs a warehouse.",
                },
            ],
        });
        expect(await rowOf()).toMatchObject({ basis: "research", fit: false, runId: run.id });
        const known = await listFitExamples({ companyId, programId: program.id, segmentKey: key });
        expect(known.find(e => e.resolveKey === partner.org.resolveKey)).toMatchObject({
            source: "research",
            good: false,
        });
    });

    it("keeps research's no about one kind of buyer apart from the whole segment's answer", async () => {
        // A segment that sells to two kinds of buyer: the run asks the listings about both,
        // research asks about the one kind each company was filed under.
        const program = await createProgram({
            companyId,
            userId: "u1",
            input: {
                name: "Two kinds",
                offering: "Picking robots for fulfilment warehouses",
                categories: ["fulfilment"],
                hsCodes: [],
                targetTerritories: [{ country: "NL" }],
                partnerKinds: ["distributor", "retailer"],
                constraints: null,
                knownPartnerDomains: [],
                customerDomains: [],
                intent: "partners",
            },
        });
        const run = await createRun({
            companyId,
            programId: program.id,
            userId: "u1",
            options: { maxCandidates: 25, mode: "live" },
        });
        const ctx = { runId: run.id, companyId, programId: program.id };
        const prepared = await prepareRun(ctx, ports(pool("Kinds"), []));
        const runKey = segmentKey(program, run.options);

        const partners = await listPartners(companyId, { programId: program.id });
        const [ruledOut, confirmed] = prepared.candidateRelationshipIds
            .slice(0, 2)
            .map(id => partners.find(item => item.relationship.id === id)!);
        const askedKey = (partner: (typeof partners)[number]) =>
            segmentKey(program, {
                partnerKinds: [partner.relationship.kind],
                territories: partner.relationship.territory
                    ? [partner.relationship.territory]
                    : undefined,
            });
        expect(askedKey(ruledOut!)).not.toBe(runKey);

        const research = (fit: boolean): DistributionPorts => ({
            ...ports([], []),
            profile: async () => ({
                outcome: { status: "gate_failed", dossier: null, errors: [] },
                evidence: [],
                fetchedUrls: [],
                turns: 0,
                usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
                playbookHash: "test",
                promptVersion: "test",
            }),
            judgeFit: async ({ candidates }) =>
                new Map(
                    candidates.map(c => [
                        c.id,
                        { fit, reason: fit ? "Buys these." : "Not a distributor." },
                    ])
                ),
        });
        await enrichCandidate(ctx, research(false), {
            relationshipId: ruledOut!.relationship.id,
            profile: prepared.profile,
        });
        await enrichCandidate(ctx, research(true), {
            relationshipId: confirmed!.relationship.id,
            profile: prepared.profile,
        });

        const rowOf = async (partner: (typeof partners)[number]) => {
            const rows = await testDb.db
                .select()
                .from(distributionFitVerdicts)
                .where(eq(distributionFitVerdicts.programId, program.id));
            return rows.find(row => row.resolveKey === partner.org.resolveKey)!;
        };
        // The no says "not as this kind, here": kept under that question, not the run's.
        expect(await rowOf(ruledOut!)).toMatchObject({
            basis: "research",
            fit: false,
            segmentKey: askedKey(ruledOut!),
        });
        // The yes holds for the run's wider question too.
        expect(await rowOf(confirmed!)).toMatchObject({
            basis: "research",
            fit: true,
            segmentKey: runKey,
        });

        // The next run of the whole segment starts from the yes and knows nothing of the no.
        const known = await listFitExamples({
            companyId,
            programId: program.id,
            segmentKey: runKey,
        });
        const by = new Map(known.map(e => [e.resolveKey, e]));
        expect(by.has(ruledOut!.org.resolveKey)).toBe(false);
        expect(by.get(confirmed!.org.resolveKey)).toMatchObject({ source: "research", good: true });

        // And its look at the listing counts again: the narrower no does not stand in its way.
        await saveFitVerdicts({
            companyId,
            programId: program.id,
            runId: run.id,
            basis: "listing",
            segmentKey: runKey,
            verdicts: [
                {
                    resolveKey: ruledOut!.org.resolveKey,
                    name: ruledOut!.org.name,
                    text: `${ruledOut!.org.name}. ${OPERATOR}`,
                    fit: true,
                    reason: "Runs a warehouse.",
                },
            ],
        });
        expect(await rowOf(ruledOut!)).toMatchObject({
            basis: "listing",
            fit: true,
            segmentKey: runKey,
        });
    });

    it("starts the fit check's verdicts afresh when the area moves, and still counts people's decisions", async () => {
        const program = await newProgram("Moved area");
        const start = async (companies: CompanyHit[]) => {
            const run = await createRun({
                companyId,
                programId: program.id,
                userId: "u1",
                options: { maxCandidates: 25, mode: "live" },
            });
            const rounds: string[][] = [];
            const prepared = await prepareRun(
                { runId: run.id, companyId, programId: program.id },
                ports(companies, rounds)
            );
            return { rounds, prepared };
        };
        const keysStored = async () => {
            const rows = await testDb.db
                .select()
                .from(distributionFitVerdicts)
                .where(eq(distributionFitVerdicts.programId, program.id));
            const counts = new Map<string, number>();
            for (const row of rows)
                counts.set(row.segmentKey, (counts.get(row.segmentKey) ?? 0) + 1);
            return counts;
        };

        // Run 1, in the Netherlands; then a person turns one of its companies away.
        const first = await start(pool("First"));
        const dutch = segmentKey(program);
        const firstAsked = first.rounds.flat().length;
        expect(await keysStored()).toEqual(new Map([[dutch, firstAsked]]));
        const [notAFit] = await listPartners(companyId, { programId: program.id });
        await transitionStage({
            companyId,
            relationshipId: notAFit!.relationship.id,
            to: "lost",
            actorUserId: "u1",
        });

        // The segment moves to Belgium: the fit check was asked "in the Netherlands?" before.
        const moved = await updateProgram(program.id, companyId, {
            targetTerritories: [{ country: "BE" }],
        });
        const belgian = segmentKey(moved!);
        expect(belgian).not.toBe(dutch);
        const known = await listFitExamples({
            companyId,
            programId: program.id,
            segmentKey: belgian,
        });
        // None of run 1's verdicts; the person's own decision still counts.
        expect(known.map(e => [e.resolveKey, e.source, e.good])).toEqual([
            [notAFit!.org.resolveKey, "person", false],
        ]);

        // Run 2 starts from that one decision and keeps its verdicts under the new question.
        const second = await start(pool("Second"));
        expect(second.prepared.fitCheck).toMatchObject({ learning: true, startedFrom: 1 });
        expect(second.rounds[0]).toHaveLength(10);
        const stored = await keysStored();
        expect(stored.get(belgian)).toBe(second.rounds.flat().length);
        expect(stored.get(dutch)).toBe(firstAsked);
    });

    describe("a kept verdict as the answer", () => {
        const DAY = 24 * 60 * 60 * 1000;
        /** One run of a segment over these companies; `byWords` takes the fixed order. */
        const start = async (program: { id: string }, companies: CompanyHit[], byWords = false) => {
            const run = await createRun({
                companyId,
                programId: program.id,
                userId: "u1",
                options: { maxCandidates: 25, mode: "live" },
            });
            const rounds: string[][] = [];
            const prepared = await prepareRun(
                { runId: run.id, companyId, programId: program.id },
                { ...ports(companies, rounds), ...(byWords ? { embed: null } : {}) }
            );
            return { run, rounds, prepared, asked: rounds.flat() };
        };
        const rowsOf = async (program: { id: string }) =>
            new Map(
                (
                    await testDb.db
                        .select()
                        .from(distributionFitVerdicts)
                        .where(eq(distributionFitVerdicts.programId, program.id))
                ).map(row => [row.name, row])
            );
        /** Change a kept row behind the pipeline's back, as time or a rewritten listing would. */
        const alter = (
            program: { id: string },
            name: string,
            set: Partial<{ judgedAt: Date; text: string }>
        ) =>
            testDb.db
                .update(distributionFitVerdicts)
                .set(set)
                .where(
                    and(
                        eq(distributionFitVerdicts.programId, program.id),
                        eq(distributionFitVerdicts.name, name)
                    )
                );
        /** Research on one shortlisted company, ending in the fit check's yes or no. */
        const research = async (
            program: { id: string },
            run: { id: string },
            profile: Awaited<ReturnType<typeof prepareRun>>["profile"],
            name: string,
            fit: boolean
        ) => {
            const partner = (await listPartners(companyId, { programId: program.id })).find(
                item => item.org.name === name
            )!;
            await enrichCandidate(
                { runId: run.id, companyId, programId: program.id },
                {
                    ...ports([], []),
                    profile: async () => ({
                        outcome: { status: "gate_failed", dossier: null, errors: [] },
                        evidence: [],
                        fetchedUrls: [],
                        turns: 0,
                        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
                        playbookHash: "test",
                        promptVersion: "test",
                    }),
                    judgeFit: async ({ candidates }) =>
                        new Map(
                            candidates.map(c => [
                                c.id,
                                { fit, reason: fit ? "Buys these." : "Closed last year." },
                            ])
                        ),
                },
                { relationshipId: partner.relationship.id, profile }
            );
            return partner;
        };

        it("asks a later run of the segment only about companies it has no standing verdict on", async () => {
            const program = await newProgram("Same pool again");
            const companies = pool("Again");

            const first = await start(program, companies);
            const judged = new Set(first.asked);
            expect(first.prepared.fitCheck!.known).toBeUndefined();
            const kept = await rowsOf(program);
            expect(kept.size).toBe(judged.size);

            // The same companies are gathered again.
            const second = await start(program, companies);
            expect(second.asked.filter(name => judged.has(name))).toEqual([]);
            expect(second.prepared.fitCheck).toMatchObject({
                checked: second.asked.length,
                learning: true,
                startedFrom: judged.size,
            });
            expect(second.prepared.fitCheck!.known).toBeGreaterThan(0);
            expect(second.prepared.fitCheck!.checked).toBeLessThan(
                first.prepared.fitCheck!.checked
            );
            expect(second.prepared.candidateRelationshipIds).toHaveLength(25);

            // A verdict that answered keeps its run and its date: it is not written
            // back as today's. What was asked this time is kept under this run.
            const after = await rowsOf(program);
            expect(after.size).toBe(judged.size + second.asked.length);
            for (const [name, row] of kept) {
                expect(after.get(name)!.runId).toBe(first.run.id);
                expect(after.get(name)!.judgedAt.getTime()).toBe(row.judgedAt.getTime());
            }
            for (const name of second.asked) expect(after.get(name)!.runId).toBe(second.run.id);

            // And once more: nobody either run was told about is asked again.
            const third = await start(program, companies);
            expect(
                third.asked.filter(name => judged.has(name) || second.asked.includes(name))
            ).toEqual([]);
        });

        it("asks again where a verdict ran out or the listing changed, lets research's no stand, and keeps the same list otherwise", async () => {
            const program = await newProgram("Standing verdicts");
            const companies = pool("Kept");
            const name = (rest: string) => `Kept ${rest}`;

            // By words the order of turns is the same on every run: all sixty are asked about.
            const first = await start(program, companies, true);
            expect(first.asked).toHaveLength(60);
            const shortlistOf = async (prepared: (typeof first)["prepared"]) => {
                const partners = await listPartners(companyId, { programId: program.id });
                return prepared.candidateRelationshipIds.map(
                    id => partners.find(item => item.relationship.id === id)!.org.name
                );
            };
            const before = await shortlistOf(first.prepared);
            expect(before).toHaveLength(25);

            // Nothing changed: the second run asks nobody and makes the same list.
            const same = await start(program, companies, true);
            expect(same.rounds).toEqual([]);
            expect(same.prepared.fitCheck).toMatchObject({
                checked: 0,
                known: 60,
                rounds: 0,
                rejected: 30,
            });
            expect(await shortlistOf(same.prepared)).toEqual(before);

            // Research rules one company out and confirms two.
            const profile = first.prepared.profile;
            const ruledOut = await research(program, first.run, profile, name("Operator 7"), false);
            await research(program, first.run, profile, name("Operator 8"), true);
            await research(program, first.run, profile, name("Operator 9"), true);
            const key = segmentKey(program);
            expect((await rowsOf(program)).get(name("Operator 7"))).toMatchObject({
                basis: "research",
                fit: false,
                segmentKey: key,
            });

            // Time passes: two listing verdicts and one of research's yes are past
            // ninety days, research's no is over a year old, and one listing was
            // judged on other words than it shows today.
            const tooOld = new Date(Date.now() - 91 * DAY);
            await alter(program, name("Operator 3"), { judgedAt: tooOld });
            await alter(program, name("Agency 2"), { judgedAt: tooOld });
            await alter(program, name("Operator 9"), { judgedAt: tooOld });
            await alter(program, name("Operator 7"), {
                judgedAt: new Date(Date.now() - 400 * DAY),
                text: "Kept Operator 7 BV.",
            });
            await alter(program, name("Operator 8"), { text: "Kept Operator 8 BV." });
            await alter(program, name("Operator 5"), {
                text: "Kept Operator 5. Web design studio.",
            });

            const again = await start(program, companies, true);
            expect([...again.asked].sort()).toEqual(
                ["Agency 2", "Operator 3", "Operator 5", "Operator 9"].map(name)
            );
            expect(again.prepared.fitCheck).toMatchObject({
                checked: 4,
                known: 56,
                // The thirty agencies, and the company research ruled out.
                rejected: 31,
            });
            const list = await shortlistOf(again.prepared);
            expect(list).toHaveLength(25);
            expect(list).not.toContain(name("Operator 7"));
            expect(list).toContain(name("Operator 8"));
            // The company research ruled out is not researched a second time either.
            expect(again.prepared.candidateRelationshipIds).not.toContain(ruledOut.relationship.id);

            const rows = await rowsOf(program);
            // Research's no stands as it was; its confirmed yes still answers.
            expect(rows.get(name("Operator 7"))).toMatchObject({
                basis: "research",
                fit: false,
                runId: first.run.id,
            });
            expect(rows.get(name("Operator 8"))).toMatchObject({
                basis: "research",
                fit: true,
                runId: first.run.id,
            });
            // Research's yes had run out, so what the listing says now is kept in its place.
            expect(rows.get(name("Operator 9"))).toMatchObject({
                basis: "listing",
                fit: true,
                runId: again.run.id,
            });
            // The ones asked again are kept afresh, on today's words.
            for (const asked of ["Agency 2", "Operator 3", "Operator 5"].map(name)) {
                const row = rows.get(asked)!;
                expect(row.runId).toBe(again.run.id);
                expect(Date.now() - row.judgedAt.getTime()).toBeLessThan(DAY);
            }
            expect(rows.get(name("Operator 5"))!.text).toContain(OPERATOR);

            // So the next run asks nobody.
            const next = await start(program, companies, true);
            expect(next.rounds).toEqual([]);
            expect(next.prepared.fitCheck).toMatchObject({ checked: 0, known: 60, rejected: 31 });
        });

        it("asks again about a company a person has decided on, whatever the fit check kept", async () => {
            const program = await newProgram("Person decides");
            const companies = pool("Decided");
            const name = (rest: string) => `Decided ${rest}`;
            const first = await start(program, companies, true);
            expect(first.asked).toHaveLength(60);

            // Research rules one shortlisted company out, and a person qualifies it all the same.
            const overruled = await research(
                program,
                first.run,
                first.prepared.profile,
                name("Operator 4"),
                false
            );
            expect((await rowsOf(program)).get(name("Operator 4"))).toMatchObject({
                basis: "research",
                fit: false,
            });
            await transitionStage({
                companyId,
                relationshipId: overruled.relationship.id,
                to: "qualified",
                actorUserId: "u1",
            });
            // A person qualifies another, whose kept verdict says yes as well.
            const agreed = (await listPartners(companyId, { programId: program.id })).find(
                item => item.org.name === name("Operator 6")
            )!;
            await transitionStage({
                companyId,
                relationshipId: agreed.relationship.id,
                to: "qualified",
                actorUserId: "u1",
            });

            // Neither kept verdict answers any more; every other one still does.
            const everyone = [...(await rowsOf(program)).values()].map(row => row.resolveKey);
            expect(everyone).toHaveLength(60);
            const kept = await listKeptVerdicts({
                companyId,
                programId: program.id,
                segmentKey: segmentKey(program),
                resolveKeys: everyone,
            });
            expect(kept).toHaveLength(58);
            const keys = new Set(kept.map(row => row.resolveKey));
            expect(keys.has(overruled.org.resolveKey)).toBe(false);
            expect(keys.has(agreed.org.resolveKey)).toBe(false);

            // The next run asks about those two, as it did before kept verdicts were answers,
            // and research's no does not keep the company the person qualified off its list.
            const second = await start(program, companies, true);
            expect([...second.asked].sort()).toEqual([name("Operator 4"), name("Operator 6")]);
            expect(second.prepared.fitCheck).toMatchObject({ checked: 2, known: 58, rejected: 30 });
            // Research's no is still kept; only the person's decision set it aside.
            expect((await rowsOf(program)).get(name("Operator 4"))).toMatchObject({
                basis: "research",
                fit: false,
            });
        });

        it("reads kept verdicts for one question and the companies asked for, however many", async () => {
            const program = await newProgram("Kept rows");
            const key = segmentKey(program);
            const other = segmentKey({
                ...program,
                offering: "Shelving for fulfilment warehouses",
            });
            const verdicts = (from: number, count: number, fit: boolean) =>
                Array.from({ length: count }, (_, i) => ({
                    resolveKey: `d:kept-${from + i}.example`,
                    name: `Kept ${from + i}`,
                    text: `Kept ${from + i}. ${fit ? OPERATOR : AGENCY}`,
                    fit,
                    reason: fit ? "Runs a warehouse." : null,
                }));
            const save = (segment: string, rows: ReturnType<typeof verdicts>) =>
                saveFitVerdicts({
                    companyId,
                    programId: program.id,
                    runId: null,
                    basis: "listing",
                    segmentKey: segment,
                    verdicts: rows,
                });
            // More rows than one query asks for at a time, and some under another question.
            await save(key, verdicts(0, 620, true));
            await save(other, verdicts(620, 5, false));

            const asked = [
                ...Array.from({ length: 610 }, (_, i) => `d:kept-${i}.example`),
                "d:kept-622.example",
                "d:never-met.example",
                // A key given twice is one company.
                "d:kept-0.example",
            ];
            const kept = await listKeptVerdicts({
                companyId,
                programId: program.id,
                segmentKey: key,
                resolveKeys: asked,
            });
            expect(kept).toHaveLength(610);
            expect(new Set(kept.map(row => row.resolveKey)).size).toBe(610);
            expect(kept[0]).toMatchObject({
                basis: "listing",
                fit: true,
                reason: "Runs a warehouse.",
            });
            expect(kept[0]!.judgedAt).toBeInstanceOf(Date);
            expect(kept.find(row => row.resolveKey === "d:kept-3.example")!.text).toBe(
                `Kept 3. ${OPERATOR}`
            );
            // The other question's verdicts are its own.
            const others = await listKeptVerdicts({
                companyId,
                programId: program.id,
                segmentKey: other,
                resolveKeys: asked,
            });
            expect(others.map(row => [row.resolveKey, row.fit, row.reason])).toEqual([
                ["d:kept-622.example", false, null],
            ]);
            expect(
                await listKeptVerdicts({
                    companyId,
                    programId: program.id,
                    segmentKey: key,
                    resolveKeys: [],
                })
            ).toEqual([]);
        });

        it("lets a look at the listing replace research's yes once it has run out, never research's no", async () => {
            const program = await newProgram("Research ages");
            const key = segmentKey(program);
            const verdict = (name: string, fit: boolean) => ({
                resolveKey: `d:${name}.example`,
                name,
                text: `${name}. ${OPERATOR}`,
                fit,
                reason: fit ? "Runs a warehouse." : "Closed last year.",
            });
            const save = (
                basis: "listing" | "research",
                ...verdicts: ReturnType<typeof verdict>[]
            ) =>
                saveFitVerdicts({
                    companyId,
                    programId: program.id,
                    runId: null,
                    basis,
                    segmentKey: key,
                    verdicts,
                });
            const state = async () =>
                Object.fromEntries(
                    [...(await rowsOf(program)).values()].map(row => [
                        row.name,
                        `${row.basis}:${row.fit}`,
                    ])
                );

            await save(
                "research",
                verdict("fresh", true),
                verdict("aged", true),
                verdict("out", false)
            );
            await alter(program, "aged", { judgedAt: new Date(Date.now() - 91 * DAY) });
            await alter(program, "out", { judgedAt: new Date(Date.now() - 400 * DAY) });

            await save(
                "listing",
                verdict("fresh", false),
                verdict("aged", false),
                verdict("out", true)
            );
            expect(await state()).toEqual({
                // Research's recent yes still outranks the listing.
                fresh: "research:true",
                // Past ninety days a run asks again, and keeps what it hears.
                aged: "listing:false",
                // Research's no stands however old it is.
                out: "research:false",
            });
        });
    });
});
