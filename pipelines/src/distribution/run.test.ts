/**
 * prepareRun's discovery wiring over an in-memory program: lookalike seeds
 * come from the customers the program names and its won deals, company
 * search is told to leave out exclusions, customers and seeds, and none of
 * them reaches the shortlist even when a vendor sends them back. Fixture
 * ports (no company index) keep the old path and skip lookalikes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ResolvedOrg } from "@launchstack/tools/org-resolver";
import type { CompanyHit } from "@launchstack/tools/web-research";

import type { ProgramRecord, RunRecord } from "./types";

const store = vi.hoisted(() => ({
    program: null as unknown,
    run: null as unknown,
    exclusions: { domains: [] as string[], keys: [] as string[] },
    won: [] as string[],
    upserted: [] as ResolvedOrg[],
    /** Rows of the shortlisted organisations, in the shortlist's order. */
    shortlist: [] as string[],
    wonCalls: 0,
    /** Every status the run was moved to (updateRun). */
    statuses: [] as string[],
    /** What listFitExamples returns: verdicts known before the run. */
    examples: [] as Array<{ resolveKey: string; text: string; good: boolean; source: string }>,
    /** Every saveFitVerdicts call. */
    saved: [] as Array<{
        basis: string;
        segmentKey: string;
        verdicts: Array<{ resolveKey: string; name: string; text: string; fit: boolean }>;
    }>,
    /** The relationships the run filed, as upsertCandidateRelationships returned them. */
    filed: [] as Array<{
        id: string;
        orgId: string;
        kind: string;
        territory: unknown;
        stage: string;
    }>,
    /** What research came to, by relationship id (setResearchResult). */
    researched: new Map<
        string,
        { fitBreakdown: { territoryMatch: number }; riskFlags: string[] }
    >(),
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

/** The kept verdicts table, as listKeptVerdicts reads it: one row per company. */
const keptTable = vi.hoisted(() => ({
    rows: [] as Array<{
        resolveKey: string;
        name: string;
        text: string;
        fit: boolean;
        reason: string | null;
        basis: "listing" | "research";
        segmentKey: string;
        judgedAt: Date;
    }>,
    /** Every listKeptVerdicts call. */
    reads: [] as Array<{ segmentKey: string; resolveKeys: readonly string[] }>,
    /** Set to make listKeptVerdicts fail. */
    error: null as Error | null,
}));

vi.mock("./db", () => ({
    getProgram: async () => store.program,
    getRun: async () => store.run,
    updateRun: async (_id: string, _companyId: bigint, patch: { status?: string }) => {
        if (patch.status) store.statuses.push(patch.status);
    },
    listExclusions: async () => store.exclusions,
    listWonDomains: async () => {
        store.wonCalls += 1;
        return store.won;
    },
    upsertOrgs: async ({ orgs }: { orgs: ResolvedOrg[] }) => {
        store.upserted = orgs;
        return orgs.map((o, i) => ({ id: `org-${i}`, resolveKey: o.resolveKey, kgEntityId: 1 }));
    },
    findKnownOrgEntity: async () => null,
    updateOrg: async () => undefined,
    listFitExamples: async () => store.examples,
    saveFitVerdicts: async (args: (typeof store.saved)[number]) => {
        store.saved.push(args);
    },
    // As the query does: this question's verdicts on these companies, nobody else's.
    listKeptVerdicts: async (args: (typeof keptTable.reads)[number]) => {
        keptTable.reads.push(args);
        if (keptTable.error) throw keptTable.error;
        return keptTable.rows.filter(
            row => row.segmentKey === args.segmentKey && args.resolveKeys.includes(row.resolveKey)
        );
    },
    upsertCandidateRelationships: async ({
        items,
    }: {
        items: Array<{ orgId: string; kind: string; territory: unknown }>;
    }) => {
        store.shortlist = items.map(item => item.orgId);
        store.filed = items.map((item, i) => ({ id: `rel-${i}`, ...item, stage: "lead" }));
        return store.filed;
    },
    // What enrichCandidate reads and writes: the rows prepareRun left.
    getRelationship: async (id: string) => store.filed.find(r => r.id === id) ?? null,
    getOrg: async (id: string) => {
        const org = store.upserted[Number(id.replace("org-", ""))];
        return org ? { ...org, id, kgEntityId: 1, sizeBand: null } : null;
    },
    listEvidenceForOrg: async () => [],
    setResearchResult: async (
        id: string,
        _companyId: bigint,
        result: { fitBreakdown: { territoryMatch: number }; riskFlags: string[] }
    ) => {
        store.researched.set(id, result);
    },
    recordRunResult: async () => undefined,
    touchRun: async () => undefined,
    addEvent: async () => undefined,
}));

import { createFixturePorts } from "./fixture";
import {
    enrichCandidate,
    finalizeRun,
    prepareRun,
    runDistributionPipeline,
    type DistributionPorts,
} from "./run";
import { FIT_NOT_CHECKED_FLAG } from "./score";
import { fakeEmbed } from "./semantic.fixture";
import { LEARNING_ROUND, segmentKey } from "./shortlist";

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
    knownPartnerDomains: ["partner.example"],
    customerDomains: ["customer-one.example", "customer-two.example"],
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
    status: "queued",
    options: { maxCandidates: 25, mode: "live" },
    plan: null,
    summary: null,
    candidateOrgIds: null,
    creditsUsed: 0,
    errorMessage: null,
    createdAt: new Date(),
    startedAt: null,
    completedAt: null,
    input: null,
    endReason: null,
} satisfies RunRecord;

const ctx = { runId: "run-1", companyId: 1n, programId: "prog-1" };

const hit = (domain: string, title: string): CompanyHit => ({
    title,
    url: `https://${domain}/`,
    domain,
    description: "Fulfilment and warehousing for webshops.",
});

/** Every company we must never prospect, sent back by a vendor that ignores exclusions. */
const NEVER = [
    "customer-one.example",
    "customer-two.example",
    "won.example",
    "partner.example",
    "contacted.example",
];

function livePorts(calls: {
    described: string[][];
    searches: Array<{ query: string; excludeDomains: readonly string[] }>;
}): DistributionPorts {
    return {
        model: { respond: vi.fn() },
        fetchPage: vi.fn(),
        searchWeb: async () => {
            throw new Error("discovery must use company search when it is configured");
        },
        searchCompanies: async (query, options) => {
            calls.searches.push({ query, excludeDomains: options.excludeDomains });
            const fresh = query.startsWith("Companies similar to")
                ? hit("lookalike-fulfilment.example", "Lookalike Fulfilment BV")
                : hit("fresh-warehouse.example", "Home | Fresh Warehouse BV");
            return [...NEVER.map(d => hit(d, d)), fresh];
        },
        describeCompanies: async urls => {
            calls.described.push(urls);
            return [];
        },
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
    };
}

beforeEach(() => {
    store.program = program;
    store.run = run;
    // What listExclusions returns for this program: its exclusions, the
    // customers it names, and every company already past candidate.
    store.exclusions = {
        domains: [
            "partner.example",
            "customer-one.example",
            "customer-two.example",
            "won.example",
            "contacted.example",
        ],
        keys: [],
    };
    store.won = ["won.example"];
    store.upserted = [];
    store.shortlist = [];
    store.wonCalls = 0;
    store.statuses = [];
    store.examples = [];
    store.saved = [];
    store.filed = [];
    store.researched = new Map();
});

describe("prepareRun discovery", () => {
    it("keeps checking down the ranking when the fit check rejects a whole batch", async () => {
        const calls = { described: [] as string[][], searches: [] };
        const companies = Array.from({ length: 80 }, (_, i) =>
            hit(`firm-${i}.example`, `Fulfilment Firm ${i}`)
        );
        const rounds: number[] = [];
        const ports: DistributionPorts = {
            ...livePorts(calls),
            searchCompanies: async query =>
                query.startsWith("Companies similar to") ? [] : companies,
            // The first batch is all no's; everyone after it is a yes.
            judgeFit: async ({ candidates }) => {
                rounds.push(candidates.length);
                const no = rounds.length === 1;
                return new Map(
                    candidates.map(c => [c.id, { fit: !no, reason: no ? "No." : "Yes." }])
                );
            },
        };
        const prepared = await prepareRun(ctx, ports);

        expect(rounds.length).toBeGreaterThan(1);
        expect(prepared.candidateRelationshipIds.length).toBeGreaterThan(0);
        expect(prepared.warnings.join(" ")).toContain(`${rounds[0]} the fit check judged`);
    });

    it("ranks confirmed local first, and lets the fit check decide on a country a text names", async () => {
        const calls = { described: [] as string[][], searches: [] };
        const about = (domain: string, title: string, description: string): CompanyHit => ({
            ...hit(domain, title),
            description,
        });
        const asked: Array<{ where: string; seller: unknown; ids: string[] }> = [];
        const ports: DistributionPorts = {
            ...livePorts(calls),
            searchCompanies: async query =>
                query.startsWith("Companies similar to")
                    ? []
                    : [
                          about("silent.example", "Silent Fulfilment", "Fulfilment for webshops."),
                          about("berlin.example", "Berlin Fulfilment", "Fulfilment in Germany."),
                          about(
                              "sourcing.example",
                              "Sourcing Fulfilment",
                              "Fulfilment with parts from Germany."
                          ),
                          about(
                              "local.example",
                              "Local Fulfilment",
                              "Fulfilment in the Netherlands."
                          ),
                      ],
            judgeFit: async ({ where, seller, candidates }) => {
                asked.push({ where, seller, ids: candidates.map(c => c.name) });
                return new Map(
                    candidates.map(c => [
                        c.id,
                        c.name === "Berlin Fulfilment"
                            ? { fit: false, reason: "It is in Germany." }
                            : { fit: true, reason: "Fulfilment." },
                    ])
                );
            },
        };
        const prepared = await prepareRun(ctx, ports);

        expect(asked[0]!.where).toBe("Netherlands");
        expect(asked[0]!.seller).toBeTruthy();
        // Everything goes to the fit check: confirmed first, named elsewhere last.
        expect(asked[0]!.ids[0]).toBe("Local Fulfilment");
        expect(asked[0]!.ids.slice(-2).sort()).toEqual([
            "Berlin Fulfilment",
            "Sourcing Fulfilment",
        ]);
        const names = store.upserted.map(o => o.name);
        expect(names[0]).toBe("Local Fulfilment");
        expect(names).not.toContain("Berlin Fulfilment");
        // Kept by the fit check: the country its text named was not where it is.
        const sourcing = store.upserted.find(o => o.name === "Sourcing Fulfilment")!;
        expect(sourcing.country).toBeNull();
        expect(prepared.warnings.join(" ")).toMatch(/1 the fit check judged/);
    });

    it("seeds lookalikes from named customers and won deals, and never shortlists them", async () => {
        const calls = {
            described: [] as string[][],
            searches: [] as Array<{ query: string; excludeDomains: readonly string[] }>,
        };
        const prepared = await prepareRun(ctx, livePorts(calls));

        expect(calls.described).toEqual([
            [
                "https://customer-two.example/",
                "https://customer-one.example/",
                "https://won.example/",
            ],
        ]);
        expect(calls.searches.map(s => s.query)).toEqual(
            expect.arrayContaining([
                "fulfilment warehouses Netherlands",
                "Companies similar to customer-two.example",
                "Companies similar to customer-one.example",
                "Companies similar to won.example",
            ])
        );
        for (const s of calls.searches)
            expect(s.excludeDomains).toEqual(expect.arrayContaining(NEVER));

        expect(store.upserted.map(o => o.domain).sort()).toEqual([
            "fresh-warehouse.example",
            "lookalike-fulfilment.example",
        ]);
        expect(store.upserted.find(o => o.domain === "fresh-warehouse.example")!.name).toBe(
            "Fresh Warehouse BV"
        );
        expect(prepared.sources.map(s => [s.source, s.status, s.results])).toEqual([
            ["lookalike", "ok", 3],
            ["place", "skipped", 0],
            ["trade", "skipped", 0],
            ["web", "ok", 1],
        ]);
        expect(prepared.candidateRelationshipIds).toHaveLength(2);
    });

    it("keeps fixture runs on their own search and skips lookalikes", async () => {
        const prepared = await prepareRun(ctx, createFixturePorts({ category: "fulfilment" }));
        expect(store.wonCalls).toBe(0);
        const bySource = Object.fromEntries(prepared.sources.map(s => [s.source, s]));
        expect(bySource.web!.status).toBe("ok");
        expect(bySource.lookalike).toMatchObject({
            status: "skipped",
            detail: "needs Exa as the search engine",
        });
        expect(store.upserted.some(o => o.domain !== null && NEVER.includes(o.domain))).toBe(false);
    });
});

describe("prepareRun with a ranking that learns", () => {
    // Two kinds of company the search returns. More of the brief's own words
    // sit in the agencies' listings, so the fixed ranking puts every agency
    // first; only the warehouse operators would buy picking robots.
    const AGENCIES = 30;
    const OPERATORS = 30;
    const companies: CompanyHit[] = [
        ...Array.from({ length: AGENCIES }, (_, i) => ({
            ...hit(`agency-${i}.example`, `Agency ${i}`),
            description:
                "Picking robots and fulfilment warehouses: software consultancy and marketing agency for webshops.",
        })),
        ...Array.from({ length: OPERATORS }, (_, i) => ({
            ...hit(`operator-${i}.example`, `Operator ${i}`),
            description:
                "Fulfilment warehouses operator: picking, storage and shipping for webshops.",
        })),
    ];
    const isOperator = (name: string): boolean => name.startsWith("Operator");

    function learningPorts(rounds: string[][], judge = true): DistributionPorts {
        return {
            ...livePorts({ described: [], searches: [] }),
            searchCompanies: async query =>
                query.startsWith("Companies similar to") ? [] : companies,
            embed: fakeEmbed,
            judgeFit: judge
                ? async ({ candidates }) => {
                      rounds.push(candidates.map(c => c.name));
                      return new Map(
                          candidates.map(c => [
                              c.id,
                              isOperator(c.name)
                                  ? { fit: true, reason: "Runs a warehouse." }
                                  : { fit: false, reason: "An agency." },
                          ])
                      );
                  }
                : null,
        };
    }

    it("asks in small rounds, turns to the kind the verdicts favour, and keeps every verdict", async () => {
        const rounds: string[][] = [];
        const prepared = await prepareRun(ctx, learningPorts(rounds));

        expect(rounds[0]).toHaveLength(LEARNING_ROUND);
        const asked = rounds.flat();
        // The fixed ranking would ask all thirty agencies before the first operator.
        expect(asked.filter(name => !isOperator(name)).length).toBeLessThan(AGENCIES / 2);
        expect(prepared.candidateRelationshipIds).toHaveLength(25);
        expect(prepared.fitCheck).toEqual({
            checked: asked.length,
            rounds: rounds.length,
            rejected: asked.filter(name => !isOperator(name)).length,
            learning: true,
            startedFrom: 0,
        });

        expect(store.saved).toHaveLength(1);
        const saved = store.saved[0]!;
        expect(saved.basis).toBe("listing");
        expect(saved.segmentKey).toBe(segmentKey(program));
        expect(saved.verdicts.map(v => v.name).sort()).toEqual([...asked].sort());
        expect(saved.verdicts.every(v => v.fit === isOperator(v.name))).toBe(true);
        expect(saved.verdicts[0]!.text).toContain(saved.verdicts[0]!.name);
    });

    it("starts from the verdicts it is given and asks the right kind first", async () => {
        // An earlier run met four companies of each kind; none of them comes back.
        store.examples = [
            ...Array.from({ length: 4 }, (_, i) => ({
                resolveKey: `d:old-agency-${i}.example`,
                text: `Old Agency ${i}. Picking robots and fulfilment warehouses: software consultancy and marketing agency for webshops.`,
                good: false,
                source: "listing",
            })),
            ...Array.from({ length: 4 }, (_, i) => ({
                resolveKey: `d:old-operator-${i}.example`,
                text: `Old Operator ${i}. Fulfilment warehouses operator: picking, storage and shipping for webshops.`,
                good: true,
                // Two were won by a person, two judged a fit by an earlier run.
                source: i < 2 ? "person" : "listing",
            })),
        ];
        const rounds: string[][] = [];
        const prepared = await prepareRun(ctx, learningPorts(rounds));

        expect(prepared.fitCheck?.startedFrom).toBe(8);
        expect(rounds[0]!.filter(isOperator).length).toBeGreaterThanOrEqual(LEARNING_ROUND - 2);
        // Nearly every check lands on a company that fits: about thirty for twenty-five places.
        expect(prepared.fitCheck!.checked).toBeLessThanOrEqual(34);
    });

    it("without a fit check, orders the list by what earlier verdicts taught", async () => {
        const before = await prepareRun(ctx, learningPorts([], false));
        expect(before.fitCheck).toBeUndefined();
        // By relevance alone: the agencies lead.
        expect(store.upserted.slice(0, 10).every(o => !isOperator(o.name))).toBe(true);

        store.examples = [
            ...Array.from({ length: 4 }, (_, i) => ({
                resolveKey: `d:old-agency-${i}.example`,
                text: `Old Agency ${i}. Picking robots and fulfilment warehouses: software consultancy and marketing agency for webshops.`,
                good: false,
                source: "person",
            })),
            ...Array.from({ length: 4 }, (_, i) => ({
                resolveKey: `d:old-operator-${i}.example`,
                text: `Old Operator ${i}. Fulfilment warehouses operator: picking, storage and shipping for webshops.`,
                good: true,
                source: "person",
            })),
        ];
        await prepareRun(ctx, learningPorts([], false));
        expect(store.upserted.slice(0, 10).every(o => isOperator(o.name))).toBe(true);
        expect(store.saved).toHaveLength(0);
    });

    it("keeps the fixed order and today's rounds when companies are matched by words", async () => {
        const rounds: string[][] = [];
        const prepared = await prepareRun(ctx, { ...learningPorts(rounds), embed: null });
        expect(rounds[0]).toHaveLength(50);
        expect(prepared.fitCheck?.learning).toBe(false);
        expect(prepared.fitCheck?.startedFrom).toBe(0);
    });

    /** The shortlist's company names, in its order. */
    const shortlisted = (): string[] =>
        store.shortlist.map(id => store.upserted[Number(id.replace("org-", ""))]!.name);
    const COULD_NOT_FINISH =
        "The fit check could not finish; part of the list is ranked by meaning only.";
    const COULD_NOT_RUN = "The fit check could not run; nobody on the list was checked.";
    const ONLY_THE_READ =
        "The fit check could not finish; the list holds only the companies it read.";

    it("fills the places a broken-off fit check left open from the ranking", async () => {
        const rounds: string[][] = [];
        const ports = learningPorts(rounds);
        let calls = 0;
        const prepared = await prepareRun(ctx, {
            ...ports,
            judgeFit: async input => {
                calls += 1;
                if (calls === 2) throw new Error("model down");
                return ports.judgeFit!(input);
            },
        });

        // One round was read; the model failed on the second.
        expect(rounds).toHaveLength(1);
        const read = rounds[0]!;
        const turnedAway = read.filter(name => !isOperator(name));
        expect(prepared.fitCheck).toEqual({
            checked: LEARNING_ROUND,
            rounds: 1,
            rejected: turnedAway.length,
            learning: true,
            startedFrom: 0,
            incomplete: true,
        });
        expect(prepared.warnings).toContain(COULD_NOT_FINISH);

        // The list is full all the same, and nobody the check turned away is on it.
        const names = shortlisted();
        expect(names).toHaveLength(25);
        expect(names.filter(name => turnedAway.includes(name))).toEqual([]);
        // First the companies it read and kept, then the ranking's next ones, unread.
        const kept = read.filter(isOperator);
        expect(kept.length).toBeGreaterThan(0);
        expect(names.slice(0, kept.length).sort()).toEqual([...kept].sort());
        const unread = store.upserted.map(o => o.name).filter(name => !read.includes(name));
        expect(names.slice(kept.length)).toEqual(unread.slice(0, 25 - kept.length));
        // What was read is still kept for the next run.
        expect(store.saved[0]!.verdicts.map(v => v.name).sort()).toEqual([...read].sort());
    });

    it("leaves the whole list to the ranking when the fit check fails at once", async () => {
        const prepared = await prepareRun(ctx, {
            ...learningPorts([]),
            judgeFit: async () => {
                throw new Error("model down");
            },
        });
        expect(prepared.fitCheck).toMatchObject({ checked: 0, rounds: 0, incomplete: true });
        expect(prepared.warnings).toContain(COULD_NOT_RUN);
        expect(prepared.warnings).not.toContain(COULD_NOT_FINISH);
        expect(shortlisted()).toEqual(store.upserted.slice(0, 25).map(o => o.name));
    });

    it("says so when a broken-off fit check leaves only the companies it read", async () => {
        // Every listing names Germany, outside this Dutch segment. The fit check
        // reads such a company and may keep it; unread, it is out, as with no check.
        const elsewhere: CompanyHit[] = Array.from({ length: 30 }, (_, i) => ({
            ...hit(`german-operator-${i}.example`, `German Operator ${i}`),
            description:
                "Fulfilment warehouses operator, with customers in Hamburg, Germany: picking, storage and shipping for webshops.",
        }));
        let calls = 0;
        const prepared = await prepareRun(ctx, {
            ...learningPorts([]),
            searchCompanies: async query =>
                query.startsWith("Companies similar to") ? [] : elsewhere,
            judgeFit: async ({ candidates }) => {
                calls += 1;
                if (calls === 2) throw new Error("model down");
                return new Map(
                    candidates.map(c => [c.id, { fit: true, reason: "Ships to the Netherlands." }])
                );
            },
        });
        expect(prepared.fitCheck).toMatchObject({ checked: LEARNING_ROUND, incomplete: true });
        // The ten it read and kept; the twenty it never reached stay out of the area.
        expect(shortlisted()).toHaveLength(LEARNING_ROUND);
        expect(prepared.warnings).toContain(ONLY_THE_READ);
        expect(prepared.warnings).not.toContain(COULD_NOT_FINISH);
    });

    it("still checks every round when an earlier verdict's embedding is broken", async () => {
        store.examples = [
            {
                resolveKey: "d:broken.example",
                text: "Broken Listing. Fulfilment warehouses operator.",
                good: true,
                source: "listing",
            },
        ];
        const rounds: string[][] = [];
        const prepared = await prepareRun(ctx, {
            ...learningPorts(rounds),
            embed: async texts =>
                (await fakeEmbed(texts)).map((vector, i) =>
                    texts[i]!.startsWith("Broken") ? vector.map(() => Number.NaN) : vector
                ),
        });
        // The broken verdict is left out; the fit check runs as on a first run.
        expect(prepared.fitCheck).toMatchObject({ learning: true, startedFrom: 0 });
        expect(prepared.fitCheck!.checked).toBeGreaterThanOrEqual(25);
        expect(rounds[0]).toHaveLength(LEARNING_ROUND);
        expect(shortlisted()).toHaveLength(25);
        expect(shortlisted().every(isOperator)).toBe(true);
    });

    it("keeps verdicts under the question this run asked, not the segment's widest one", async () => {
        const options = {
            ...run.options,
            territories: [{ country: "NL", region: "Utrecht" }],
            partnerKinds: ["retailer" as const],
        };
        store.program = {
            ...program,
            targetTerritories: [{ country: "NL" }, { country: "BE" }],
            partnerKinds: ["distributor", "retailer"],
        };
        store.run = { ...run, options };
        await prepareRun(ctx, learningPorts([]));

        const narrowed = segmentKey(store.program as ProgramRecord, options);
        expect(store.saved[0]!.segmentKey).toBe(narrowed);
        expect(narrowed).not.toBe(segmentKey(store.program as ProgramRecord));
    });

    describe("on a segment it has run before", () => {
        const emptyTable = () => {
            keptTable.rows = [];
            keptTable.reads = [];
            keptTable.error = null;
        };
        beforeEach(emptyTable);
        afterEach(emptyTable);
        const DAY = 24 * 60 * 60 * 1000;
        /**
         * Put what the run just kept into the table, one row per company as
         * ./db's saveFitVerdicts keeps them, and clear the slate for the next run.
         */
        function keep(): void {
            for (const call of store.saved)
                for (const v of call.verdicts) {
                    const row = {
                        resolveKey: v.resolveKey,
                        name: v.name,
                        text: v.text,
                        fit: v.fit,
                        reason: (v as { reason?: string | null }).reason ?? null,
                        basis: call.basis as "listing" | "research",
                        segmentKey: call.segmentKey,
                        judgedAt: new Date(),
                    };
                    const at = keptTable.rows.findIndex(k => k.resolveKey === row.resolveKey);
                    if (at < 0) keptTable.rows.push(row);
                    else keptTable.rows[at] = row;
                }
            store.examples = keptTable.rows.map(row => ({
                resolveKey: row.resolveKey,
                text: row.text,
                good: row.fit,
                source: row.basis,
            }));
            store.saved = [];
            keptTable.reads = [];
            store.upserted = [];
            store.shortlist = [];
        }
        const keptOn = (name: string) => keptTable.rows.find(row => row.name === name)!;
        /** Companies matched by words: the fixed order, the same turns on every run. */
        const byWords = (rounds: string[][]): DistributionPorts => ({
            ...learningPorts(rounds),
            embed: null,
        });
        const savedNames = (): string[] =>
            store.saved.flatMap(call => call.verdicts.map(v => v.name)).sort();

        it("asks the fit check only about companies it has no standing verdict on", async () => {
            const first: string[][] = [];
            await prepareRun(ctx, learningPorts(first));
            const judged = new Set(first.flat());
            keep();

            // What the second run does when it asks about everyone again: the same
            // start, with no kept verdict to answer for anybody.
            const table = keptTable.rows;
            keptTable.rows = [];
            const everyone: string[][] = [];
            await prepareRun(ctx, learningPorts(everyone));
            const asksAgain = { asked: everyone.flat(), list: shortlisted() };
            expect(asksAgain.asked.filter(name => judged.has(name)).length).toBeGreaterThan(0);
            keptTable.rows = table;
            store.saved = [];
            keptTable.reads = [];

            const second: string[][] = [];
            const prepared = await prepareRun(ctx, learningPorts(second));
            const asked = second.flat();

            // Nobody the first run got an answer on is asked about a second time:
            // the fit check hears of the others, in the order it would have.
            expect(asked.filter(name => judged.has(name))).toEqual([]);
            expect(asked).toEqual(asksAgain.asked.filter(name => !judged.has(name)));
            expect(prepared.fitCheck).toMatchObject({
                checked: asked.length,
                known: asksAgain.asked.length - asked.length,
                learning: true,
                // The ranking still starts from everything the first run learned.
                startedFrom: judged.size,
            });
            expect(prepared.fitCheck!.known).toBeGreaterThan(0);
            // And the list is the very one asking about everyone again would make.
            expect(shortlisted()).toEqual(asksAgain.list);
            expect(shortlisted()).toHaveLength(25);
            expect(shortlisted().every(isOperator)).toBe(true);
            // Only what the fit check said this time is kept: an answer taken
            // from the table is not written back under today's date.
            expect(savedNames()).toEqual([...asked].sort());
            // One read, for this run's question and this run's companies.
            expect(keptTable.reads).toHaveLength(1);
            expect(keptTable.reads[0]!.segmentKey).toBe(segmentKey(program));
            expect(keptTable.reads[0]!.resolveKeys).toHaveLength(companies.length);
        });

        it("asks nobody and makes the same list when every verdict still stands", async () => {
            const first: string[][] = [];
            await prepareRun(ctx, byWords(first));
            const judged = first.flat();
            const before = shortlisted();
            expect(before).toHaveLength(25);
            keep();

            const second: string[][] = [];
            const prepared = await prepareRun(ctx, byWords(second));

            expect(second).toEqual([]);
            expect(prepared.fitCheck).toEqual({
                checked: 0,
                known: judged.length,
                rounds: 0,
                rejected: judged.filter(name => !isOperator(name)).length,
                learning: false,
                startedFrom: 0,
            });
            expect(shortlisted()).toEqual(before);
            expect(prepared.warnings.join(" ")).toContain(
                `${judged.filter(name => !isOperator(name)).length} the fit check judged`
            );
            expect(savedNames()).toEqual([]);
        });

        it("asks again where a verdict is too old or was given on other words, and lets research's no stand", async () => {
            const first: string[][] = [];
            await prepareRun(ctx, byWords(first));
            const judged = first.flat();
            keep();

            const tooOld = new Date(Date.now() - 91 * DAY);
            // Given on the listing more than ninety days ago: a yes, and a no.
            keptOn("Operator 3").judgedAt = tooOld;
            keptOn("Agency 2").judgedAt = tooOld;
            // The listing read differently when this one was judged.
            keptOn("Operator 5").text = "Operator 5. Web design studio.";
            // Research ruled this one out over a year ago, and its listing has changed since.
            Object.assign(keptOn("Operator 7"), {
                basis: "research",
                fit: false,
                reason: "Closed last year.",
                text: "Operator 7 BV.",
                judgedAt: new Date(Date.now() - 400 * DAY),
            });
            // Research confirmed this one last week, on other words than today's listing.
            Object.assign(keptOn("Operator 8"), { basis: "research", text: "Operator 8 BV." });
            // And this one more than ninety days ago.
            Object.assign(keptOn("Operator 9"), {
                basis: "research",
                text: "Operator 9 BV.",
                judgedAt: tooOld,
            });

            const second: string[][] = [];
            const prepared = await prepareRun(ctx, byWords(second));

            expect(second.flat().sort()).toEqual([
                "Agency 2",
                "Operator 3",
                "Operator 5",
                "Operator 9",
            ]);
            expect(prepared.fitCheck).toMatchObject({
                checked: 4,
                known: judged.length - 4,
                // Every agency as before, and the company research had ruled out.
                rejected: judged.filter(name => !isOperator(name)).length + 1,
            });
            const names = shortlisted();
            expect(names).toHaveLength(25);
            expect(names).not.toContain("Operator 7");
            expect(names).toContain("Operator 8");
            expect(savedNames()).toEqual(["Agency 2", "Operator 3", "Operator 5", "Operator 9"]);
        });

        it("starts afresh when the segment asks another question", async () => {
            const first: string[][] = [];
            await prepareRun(ctx, byWords(first));
            keep();
            store.program = { ...program, offering: "Shelving for fulfilment warehouses" };

            const second: string[][] = [];
            const prepared = await prepareRun(ctx, byWords(second));
            expect(keptTable.reads[0]!.segmentKey).not.toBe(segmentKey(program));
            expect(second.flat().length).toBeGreaterThanOrEqual(25);
            expect(prepared.fitCheck!.known).toBeUndefined();
        });

        it("asks about everyone when the kept verdicts cannot be read", async () => {
            const first: string[][] = [];
            await prepareRun(ctx, byWords(first));
            keep();
            keptTable.error = new Error("database down");

            const second: string[][] = [];
            const prepared = await prepareRun(ctx, byWords(second));
            expect(second.flat().sort()).toEqual([...first.flat()].sort());
            expect(prepared.fitCheck!.known).toBeUndefined();
            expect(shortlisted()).toHaveLength(25);
        });

        it("does not hand a place a broken-off fit check left open to a company turned away before", async () => {
            // An earlier run was told no about everyone; research's no on the agencies stands.
            const ports = byWords([]);
            await prepareRun(ctx, {
                ...ports,
                judgeFit: async ({ candidates }) =>
                    new Map(candidates.map(c => [c.id, { fit: false, reason: "No." }])),
            });
            keep();
            keptTable.rows = keptTable.rows.filter(row => !isOperator(row.name));
            for (const row of keptTable.rows) row.basis = "research";
            store.examples = store.examples.filter(e => !isOperator(e.text));
            expect(keptTable.rows).toHaveLength(AGENCIES);

            // This run's fit check fails on its first call.
            const prepared = await prepareRun(ctx, {
                ...learningPorts([]),
                judgeFit: async () => {
                    throw new Error("model down");
                },
            });

            expect(prepared.fitCheck).toMatchObject({ checked: 0, incomplete: true });
            // By meaning alone the agencies lead the ranking; none of them gets a place.
            const names = shortlisted();
            expect(names).toHaveLength(25);
            expect(names.every(isOperator)).toBe(true);
            expect(prepared.warnings.some(w => w === COULD_NOT_RUN || w === COULD_NOT_FINISH)).toBe(
                true
            );
        });

        it("reads no kept verdicts when there is no fit check to spare", async () => {
            await prepareRun(ctx, learningPorts([], false));
            expect(keptTable.reads).toEqual([]);
        });
    });
});

describe("filing a company under one of the segment's areas", () => {
    // A segment with two areas in one country, each searched on its own.
    const oslo = { country: "NO", region: "Oslo" };
    const bergen = { country: "NO", region: "Bergen" };
    const twoAreas = {
        ...program,
        name: "NO fulfilment",
        targetTerritories: [oslo, bergen],
    } satisfies ProgramRecord;
    /** What a run of the whole segment asks: its one kind of buyer, in either area. */
    const runKey = segmentKey(twoAreas);
    /** Every area of the run, as a fit check names them. */
    const EVERY_AREA = "Oslo, Norway; Bergen, Norway";

    const about = (domain: string, title: string, description: string): CompanyHit => ({
        ...hit(domain, title),
        description,
    });
    /** A listing that says nothing about where the company is. */
    const silent = about(
        "silent-fulfilment.example",
        "Silent Fulfilment AS",
        "Fulfilment and warehousing for webshops."
    );
    /** One company per area's search, each listing naming the area that found it. */
    const oneInEach = (query: string): CompanyHit[] => [
        query.endsWith("Oslo")
            ? about(
                  "oslo-fulfilment.example",
                  "Oslo Fulfilment AS",
                  "Fulfilment and warehousing for webshops in Oslo."
              )
            : about(
                  "bergen-fulfilment.example",
                  "Bergen Fulfilment AS",
                  "Fulfilment and warehousing for webshops in Bergen."
              ),
    ];

    interface Scene {
        /** What each area's company search returns, by its query. */
        found: (query: string) => CompanyHit[];
        /** The segment, when it is not the two areas with one kind of buyer. */
        segment?: ProgramRecord;
        /** The areas this run covers, when it narrows the segment's. */
        runAreas?: Array<{ country: string; region: string }>;
        /** Companies the fit check turns away once research is in. */
        ruledOutByResearch?: string[];
        /** Companies the fit check after research leaves out of its answer. */
        unansweredByResearch?: string[];
        /** Changes to the filed relationships between the shortlist and research. */
        beforeResearch?: () => void;
    }

    /**
     * A whole run over the segment with no model and no database: company
     * search per area, a fit check that remembers what it was asked, and
     * research that reads nothing but tries the place search it is handed.
     * What it came to for each company: the area it was filed under, the
     * areas the fit check after research named, that check's verdict and the
     * key it was kept under, the area research looked for its places around,
     * and whether its score calls it outside the segment's area.
     */
    /** How the fit check after research went for each company in the last runOver, by name. */
    let checkedAfterResearch: Record<
        string,
        {
            timesAsked: number;
            researchVerdict: { fit: boolean; keptUnder: string } | undefined;
            flaggedNotChecked: boolean;
            fitUnchecked: boolean;
        }
    > = {};

    async function runOver(scene: Scene) {
        store.program = scene.segment ?? twoAreas;
        if (scene.runAreas)
            store.run = { ...run, options: { ...run.options, territories: scene.runAreas } };
        let researching = false;
        const asked: Array<{ where: string; names: string[] }> = [];
        const placesSearched = new Map<string, unknown>();
        let searchedAround: unknown = null;
        const ports: DistributionPorts = {
            ...livePorts({ described: [], searches: [] }),
            plan: async () => ({
                plan: {
                    adjacentBrands: [],
                    strategy: "",
                    queries: (scene.runAreas ?? [oslo, bergen]).map(territory => ({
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
            searchCompanies: async query =>
                query.startsWith("Companies similar to") ? [] : scene.found(query),
            // The plan has no place queries, so only research searches places.
            searchPlaces: async ({ territory }) => {
                searchedAround = territory;
                return [];
            },
            judgeFit: async ({ where, candidates }) => {
                asked.push({ where, names: candidates.map(c => c.name) });
                return new Map(
                    candidates
                        .filter(c => !(researching && scene.unansweredByResearch?.includes(c.name)))
                        .map(c => [
                            c.id,
                            researching && scene.ruledOutByResearch?.includes(c.name)
                                ? { fit: false, reason: "Closed last year." }
                                : { fit: true, reason: "Fulfilment." },
                        ])
                );
            },
            profile: async (dossierPorts, input) => {
                searchedAround = null;
                await dossierPorts.searchPlaces?.("fulfilment warehouses");
                placesSearched.set(input.org.name, searchedAround);
                return {
                    outcome: { status: "gate_failed", dossier: null, errors: [] },
                    evidence: [],
                    fetchedUrls: [],
                    turns: 0,
                    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
                    playbookHash: "test",
                    promptVersion: "test",
                };
            },
        };

        const prepared = await prepareRun(ctx, ports);
        const listingsAskedAbout = asked.map(a => a.where);
        scene.beforeResearch?.();

        researching = true;
        asked.length = 0;
        const enriched = new Map<string, Awaited<ReturnType<typeof enrichCandidate>>>();
        for (const relationshipId of prepared.candidateRelationshipIds)
            enriched.set(
                relationshipId,
                await enrichCandidate(ctx, ports, { relationshipId, profile: prepared.profile })
            );
        const askedAfterResearch = new Map(asked.map(a => [a.names[0]!, a.where]));
        const timesAskedAfterResearch = (name: string) =>
            asked.filter(a => a.names[0] === name).length;
        const researchVerdicts = new Map(
            store.saved
                .filter(save => save.basis === "research")
                .map(save => [
                    save.verdicts[0]!.name,
                    { fit: save.verdicts[0]!.fit, keptUnder: save.segmentKey },
                ])
        );

        const companies = Object.fromEntries(
            store.filed.map(relationship => {
                const org = store.upserted[Number(relationship.orgId.replace("org-", ""))]!;
                return [
                    org.name,
                    {
                        filedUnder: relationship.territory,
                        askedAfterResearch: askedAfterResearch.get(org.name),
                        researchVerdict: researchVerdicts.get(org.name),
                        placesSearchedAround: placesSearched.get(org.name),
                        calledOutsideTheArea: store.researched
                            .get(relationship.id)!
                            .riskFlags.includes("outside the segment's area"),
                    },
                ];
            })
        );
        checkedAfterResearch = Object.fromEntries(
            store.filed.map(relationship => {
                const org = store.upserted[Number(relationship.orgId.replace("org-", ""))]!;
                return [
                    org.name,
                    {
                        timesAsked: timesAskedAfterResearch(org.name),
                        researchVerdict: researchVerdicts.get(org.name),
                        flaggedNotChecked: store.researched
                            .get(relationship.id)!
                            .riskFlags.includes(FIT_NOT_CHECKED_FLAG),
                        fitUnchecked: enriched.get(relationship.id)!.fitUnchecked === true,
                    },
                ];
            })
        );
        return { listingsAskedAbout, companies };
    }

    /** The relationship a run filed for a company, by the company's name. */
    const relationshipOf = (name: string) =>
        store.filed.find(r => r.orgId === `org-${store.upserted.findIndex(o => o.name === name)}`)!;

    it("files a company under the area its listing names, and asks research's fit check about every area of the run", async () => {
        const seen = await runOver({ found: oneInEach });

        expect(seen).toEqual({
            // The listings are judged against both areas at once,
            listingsAskedAbout: [EVERY_AREA],
            companies: {
                "Oslo Fulfilment AS": {
                    filedUnder: oslo,
                    // and so is what research found: the run's own question.
                    askedAfterResearch: EVERY_AREA,
                    researchVerdict: { fit: true, keptUnder: runKey },
                    placesSearchedAround: oslo,
                    calledOutsideTheArea: false,
                },
                "Bergen Fulfilment AS": {
                    filedUnder: bergen,
                    askedAfterResearch: EVERY_AREA,
                    researchVerdict: { fit: true, keptUnder: runKey },
                    placesSearchedAround: bergen,
                    calledOutsideTheArea: false,
                },
            },
        });
    });

    it("reads the area from the listing's own words when another area's search found the company", async () => {
        // The Oslo search returns a Bergen company: gather keeps no region for
        // it, and only its description says where it is.
        const seen = await runOver({
            found: query =>
                query.endsWith("Oslo")
                    ? [
                          about(
                              "vestland-fulfilment.example",
                              "Vestland Fulfilment AS",
                              "Fulfilment and warehousing for webshops in Bergen."
                          ),
                      ]
                    : [],
        });

        expect(seen.companies).toEqual({
            "Vestland Fulfilment AS": {
                filedUnder: bergen,
                askedAfterResearch: EVERY_AREA,
                researchVerdict: { fit: true, keptUnder: runKey },
                placesSearchedAround: bergen,
                calledOutsideTheArea: false,
            },
        });
    });

    it("keeps research's no as the run's answer when the segment has one kind of buyer", async () => {
        const seen = await runOver({
            found: oneInEach,
            ruledOutByResearch: ["Bergen Fulfilment AS"],
        });

        // It answered the run's own question, so the next run starts from it.
        expect(seen.companies["Bergen Fulfilment AS"]).toMatchObject({
            askedAfterResearch: EVERY_AREA,
            researchVerdict: { fit: false, keptUnder: runKey },
        });
    });

    it("asks once more when research's fit check leaves a company out, then marks it not checked", async () => {
        await runOver({
            found: oneInEach,
            unansweredByResearch: ["Bergen Fulfilment AS"],
        });

        // Not a confirmed fit: no verdict kept, flagged on its card, counted for the run.
        expect(checkedAfterResearch["Bergen Fulfilment AS"]).toEqual({
            timesAsked: 2,
            researchVerdict: undefined,
            flaggedNotChecked: true,
            fitUnchecked: true,
        });
        // The company that was answered is checked as before.
        const answered = Object.entries(checkedAfterResearch).filter(
            ([name]) => name !== "Bergen Fulfilment AS"
        );
        expect(answered.length).toBeGreaterThan(0);
        for (const [, company] of answered)
            expect(company).toMatchObject({
                timesAsked: 1,
                researchVerdict: { fit: true },
                flaggedNotChecked: false,
                fitUnchecked: false,
            });
    });

    it("keeps research's no about one kind of buyer apart from the run's answer when the segment has two", async () => {
        const twoKinds = {
            ...twoAreas,
            partnerKinds: ["distributor", "retailer"],
        } satisfies ProgramRecord;
        const seen = await runOver({
            segment: twoKinds,
            found: oneInEach,
            ruledOutByResearch: ["Bergen Fulfilment AS"],
        });

        // Neither listing names a role, so both are filed as the first kind,
        // and research's check asks about that kind in every area of the run.
        expect(store.filed.map(r => r.kind)).toEqual(["distributor", "distributor"]);
        const asDistributor = segmentKey(twoKinds, { partnerKinds: ["distributor"] });
        expect(asDistributor).not.toBe(segmentKey(twoKinds));
        expect(seen.companies).toMatchObject({
            "Oslo Fulfilment AS": {
                askedAfterResearch: EVERY_AREA,
                researchVerdict: { fit: true, keptUnder: segmentKey(twoKinds) },
            },
            "Bergen Fulfilment AS": {
                askedAfterResearch: EVERY_AREA,
                researchVerdict: { fit: false, keptUnder: asDistributor },
            },
        });
    });

    it("keeps today's area for a listing that names none", async () => {
        const seen = await runOver({
            // Found by the Bergen search; neither says where it is.
            found: query =>
                query.endsWith("Bergen")
                    ? [
                          silent,
                          about(
                              "nordic-fulfilment.example",
                              "Nordic Fulfilment AS",
                              "Fulfilment and warehousing for webshops across Norway."
                          ),
                      ]
                    : [],
        });

        // The first of the run's areas (in the company's country, when that is known).
        const unknownArea = {
            filedUnder: oslo,
            askedAfterResearch: EVERY_AREA,
            researchVerdict: { fit: true, keptUnder: runKey },
            // Research looks for its places around that first area, as before.
            placesSearchedAround: oslo,
            calledOutsideTheArea: false,
        };
        expect(seen.companies).toEqual({
            "Silent Fulfilment AS": unknownArea,
            "Nordic Fulfilment AS": unknownArea,
        });
        expect(store.upserted.map(o => [o.name, o.country, o.region]).sort()).toEqual([
            ["Nordic Fulfilment AS", "NO", null],
            ["Silent Fulfilment AS", null, null],
        ]);
    });

    it("asks about the run's own areas, not the segment's, when a run covers part of the segment", async () => {
        const seen = await runOver({ runAreas: [bergen], found: () => [silent] });

        // The run over Bergen alone asks that narrower question of the listings and of research.
        const bergenRun = segmentKey(twoAreas, { territories: [bergen] });
        expect(bergenRun).not.toBe(runKey);
        expect(seen).toEqual({
            listingsAskedAbout: ["Bergen, Norway"],
            companies: {
                "Silent Fulfilment AS": {
                    filedUnder: bergen,
                    askedAfterResearch: "Bergen, Norway",
                    researchVerdict: { fit: true, keptUnder: bergenRun },
                    placesSearchedAround: bergen,
                    calledOutsideTheArea: false,
                },
            },
        });
    });

    it("asks about every area of the run whatever a company is filed under", async () => {
        // An imported partner with no area, and a lead an earlier run filed
        // under the wrong one: a run leaves an existing relationship as it is.
        const seen = await runOver({
            found: oneInEach,
            beforeResearch: () => {
                relationshipOf("Oslo Fulfilment AS").territory = null;
                relationshipOf("Bergen Fulfilment AS").territory = oslo;
            },
        });

        expect(seen.companies).toMatchObject({
            "Oslo Fulfilment AS": {
                filedUnder: null,
                askedAfterResearch: EVERY_AREA,
                researchVerdict: { fit: true, keptUnder: runKey },
                // With no area there is nowhere to look for its places.
                placesSearchedAround: null,
            },
            "Bergen Fulfilment AS": {
                filedUnder: oslo,
                askedAfterResearch: EVERY_AREA,
                researchVerdict: { fit: true, keptUnder: runKey },
            },
        });
    });
});

describe("runDistributionPipeline research", () => {
    /** Ports over `count` companies whose research records how many ran at once. */
    function trackingPorts(
        count: number,
        onProfile: (orgId: string) => void = () => undefined
    ): { ports: DistributionPorts; seen: { peak: number; orgs: string[] } } {
        const seen = { peak: 0, orgs: [] as string[] };
        let running = 0;
        const ports: DistributionPorts = {
            ...livePorts({ described: [], searches: [] }),
            searchCompanies: async query =>
                query.startsWith("Companies similar to")
                    ? []
                    : Array.from({ length: count }, (_, i) =>
                          hit(`firm-${i}.example`, `Fulfilment Firm ${i}`)
                      ),
            profile: async (_ports, input) => {
                running += 1;
                seen.peak = Math.max(seen.peak, running);
                seen.orgs.push(input.org.id);
                await new Promise(resolve => setTimeout(resolve, 1));
                running -= 1;
                onProfile(input.org.id);
                return {
                    outcome: { status: "gate_failed", dossier: null, errors: [] },
                    evidence: [],
                    fetchedUrls: [],
                    turns: 0,
                    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
                    modelId: "test",
                    playbookHash: "test",
                    promptVersion: "test",
                };
            },
        };
        return { ports, seen };
    }

    it("researches every candidate once, up to the ports' limit at a time", async () => {
        const { ports, seen } = trackingPorts(12);
        const summary = await runDistributionPipeline(ctx, { ...ports, enrichConcurrency: 3 });

        expect(seen.peak).toBe(3);
        expect(new Set(seen.orgs).size).toBe(12);
        expect(seen.orgs).toHaveLength(12);
        expect(summary.shortlisted).toBe(12);
        expect(summary.gateRejections).toBe(12);
        expect(store.statuses.at(-1)).toBe("completed");
    });

    it("stays one at a time when the ports set no limit", async () => {
        const { ports, seen } = trackingPorts(4);
        await runDistributionPipeline(ctx, ports);
        expect(seen.peak).toBe(1);
        expect(seen.orgs).toHaveLength(4);
    });

    it("leaves one company unresearched when its research throws, and finishes the rest", async () => {
        const { ports, seen } = trackingPorts(12, orgId => {
            if (orgId === seen.orgs[0]) throw new Error("site went away");
        });
        const summary = await runDistributionPipeline(ctx, { ...ports, enrichConcurrency: 3 });

        // Every company was tried: eleven went through research as usual, and
        // the one that threw is left unresearched instead of failing the run,
        // and is counted as such (not as a spent budget).
        expect(seen.orgs).toHaveLength(12);
        expect(summary.gateRejections).toBe(11);
        expect(summary.budgetExhausted).toBe(0);
        expect(summary.unresearched).toBe(1);
        expect(store.statuses.at(-1)).toBe("completed");
    });
});

describe("finalizeRun", () => {
    const result = (fitUnchecked: boolean) => ({
        relationshipId: "r",
        status: "ok" as const,
        fitScore: 50,
        evidenceCount: 1,
        flagged: false,
        screened: false,
        published: false,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        creditsDebited: 0,
        ...(fitUnchecked ? { fitUnchecked: true } : {}),
    });
    const prepared = {
        sources: [],
        mentions: 0,
        resolved: 3,
        excluded: 0,
        warnings: [],
        candidateRelationshipIds: ["a", "b", "c"],
    };

    it("counts the companies research's fit check gave no verdict on, and calls the run degraded", async () => {
        const summary = await finalizeRun(
            ctx,
            prepared,
            [result(true), result(false), result(true)],
            new Date()
        );
        expect(summary.fitUncheckedAfterResearch).toBe(2);
        expect(summary.degraded).toBe(true);
    });

    it("says nothing of it when every company was checked", async () => {
        const summary = await finalizeRun(ctx, prepared, [result(false)], new Date());
        expect(summary).not.toHaveProperty("fitUncheckedAfterResearch");
        expect(summary.degraded).toBe(false);
    });
});
