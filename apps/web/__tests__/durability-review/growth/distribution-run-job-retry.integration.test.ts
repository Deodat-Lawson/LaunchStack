/**
 * Growth review — the live Prospects job's research steps and the ledger
 * (G4, G5, G12). Regression tests: each case once asserted the bug and now
 * asserts the fix.
 *
 * `distributionRunJob`'s real handler, driven by a step runner that behaves
 * like Inngest's: a step's result is memoized only once it has been reported,
 * a re-invocation replays memoized steps and re-executes the rest. The real
 * `debitTokens` writes the reviewer's database. Only the outside world is
 * replaced: the ports are the fixture world (scripted model, fixture pages),
 * priced like the default ports (2,000 credits a company).
 */
jest.mock("~/env", () => ({ env: { server: {}, client: {} } }));
let mockDb: unknown = null;
jest.mock("~/server/db", () => ({
    get db() {
        return mockDb;
    },
}));
let mockEnforced = false;
/** A company whose research the provider keeps refusing (429 after the SDK's own retries). */
let mockFailDomain: string | null = null;
/** Every company's step throws outside its research (a broken balance check). */
let mockStepThrows = false;
jest.mock("~/server/deployment", () => ({
    ...jest.requireActual<object>("~/server/deployment"),
    isMeteringEnforced: () => mockEnforced,
}));
/** What each once-only debit did, by reference: the real ledger, observed. */
const mockDebitOutcomes: Array<{ referenceId: string; status: string }> = [];
jest.mock("~/lib/credits", () => {
    const actual = jest.requireActual<typeof CreditsModule>("~/lib/credits");
    return {
        ...actual,
        debitTokensOnce: async (opts: Parameters<typeof actual.debitTokensOnce>[0]) => {
            const outcome = await actual.debitTokensOnce(opts);
            mockDebitOutcomes.push({ referenceId: opts.referenceId, status: outcome.status });
            return outcome;
        },
    };
});
jest.mock("~/server/inngest/client", () => ({
    inngest: {
        createFunction: (options: unknown, trigger: unknown, handler: unknown) => ({
            options,
            trigger,
            handler,
        }),
    },
}));
jest.mock("~/server/workspace-models/scope", () => ({
    withWorkspaceChatModels: (_c: unknown, _u: unknown, fn: () => unknown) => fn(),
}));
jest.mock("~/server/prospects/matching", () => ({
    prospectEmbedder: async () => null,
    prospectFitJudge: async () => null,
}));
jest.mock("~/lib/storage", () => ({ uploadFile: jest.fn() }));
jest.mock("~/server/services/document-upload", () => ({ processDocumentUpload: jest.fn() }));
jest.mock("@launchstack/pipelines/distribution", () => {
    const actual = jest.requireActual<typeof DistributionModule>(
        "@launchstack/pipelines/distribution"
    );
    return {
        ...actual,
        // The live ports, minus the network: same metering hook, default price.
        createDefaultPorts: (options: {
            debitCredits?: Parameters<typeof actual.createFixturePorts>[0]["debitCredits"];
        }) => {
            const ports = actual.createFixturePorts({
                category: "specialty coffee",
                debitCredits: options.debitCredits,
                publishDossier: null,
            });
            ports.creditsPerCandidate = actual.DEFAULT_CREDITS_PER_CANDIDATE;
            if (mockStepThrows)
                ports.hasCredits = async () => {
                    throw new Error("connection terminated unexpectedly");
                };
            const model = ports.model;
            ports.model = {
                respond: async args => {
                    const first = args.transcript.find(t => t.role === "user");
                    const text = first && first.role === "user" ? first.text : "";
                    if (mockFailDomain && text.includes(`(${mockFailDomain})`))
                        throw new Error("429 Too Many Requests: rate limit reached for requests");
                    return model.respond(args);
                },
            };
            return ports;
        },
    };
});

import type * as DistributionModule from "@launchstack/pipelines/distribution";
import type * as CreditsModule from "~/lib/credits";
import { and, eq } from "drizzle-orm";

import {
    createProgram,
    createRun,
    getRun,
    listEvents,
    listPartners,
} from "@launchstack/pipelines/distribution/db";

import { debitTokensOnce } from "~/lib/credits";
import { distributionRunJob } from "~/server/inngest/functions/distributionRun";
import { runBudget } from "~/server/prospects/run-dispatch";
import { tokenAccounts, tokenTransactions } from "~/server/db/schema";

import { describeReviewDb, newCompany, openReviewDb, type ReviewDb } from "./reviewDb";

type Handler = (ctx: {
    event: { name: string; data: Record<string, unknown> };
    step: { run: (id: string, fn: () => Promise<unknown>) => Promise<unknown> };
    attempt: number;
}) => Promise<{ status: string; enriched: number; shortlisted: number }>;
const job = distributionRunJob as unknown as {
    options: { retries: number; cancelOn?: unknown };
    handler: Handler;
};

/** The worker ran the step's body; the process died before Inngest heard back. */
class LostBeforeReport extends Error {}

/** Inngest-like step runner: memoized by id once reported, JSON on the wire. */
function stepRunner() {
    const memo = new Map<string, unknown>();
    const executions = new Map<string, number>();
    const loseOnce = new Set<string>();
    const inFlight = new Set<Promise<unknown>>();
    const step = {
        run: (id: string, fn: () => Promise<unknown>) => {
            if (memo.has(id)) return Promise.resolve(memo.get(id));
            const p = (async () => {
                executions.set(id, (executions.get(id) ?? 0) + 1);
                const out = await fn();
                const wire: unknown = out === undefined ? null : JSON.parse(JSON.stringify(out));
                if (loseOnce.delete(id)) throw new LostBeforeReport(id);
                memo.set(id, wire);
                return wire;
            })();
            inFlight.add(p);
            void p.catch(() => undefined).finally(() => inFlight.delete(p));
            return p;
        },
    };
    const settle = async () => {
        while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
    };
    return { memo, executions, loseOnce, step, settle };
}

describeReviewDb("Growth review: live Prospects job, retries and the ledger", () => {
    jest.setTimeout(120_000);
    let h: ReviewDb;

    beforeAll(() => {
        h = openReviewDb();
        mockDb = h.db;
    });
    afterAll(async () => {
        await h?.close();
    });
    afterEach(() => {
        mockEnforced = false;
        mockFailDomain = null;
        mockStepThrows = false;
    });

    async function setUp(
        label: string,
        options: { maxCandidates?: number; freshResearch?: boolean } = {}
    ) {
        const companyId = await newCompany(h.db, label);
        const program = await createProgram({
            companyId,
            userId: "user-1",
            input: {
                name: "DACH + Benelux coffee",
                offering: "Single-origin roasted specialty coffee",
                categories: ["specialty coffee"],
                hsCodes: ["0901"],
                targetTerritories: [{ country: "DE" }, { country: "NL" }, { country: "GB" }],
                partnerKinds: ["importer", "distributor", "retailer"],
                intent: "partners",
                constraints: null,
                knownPartnerDomains: [],
                customerDomains: [],
            },
        });
        const run = await createRun({
            companyId,
            programId: program.id,
            userId: "user-1",
            options: {
                maxCandidates: options.maxCandidates ?? 10,
                mode: "live",
                ...(options.freshResearch ? { freshResearch: true } : {}),
            },
        });
        const event = {
            name: "distribution/run.requested",
            data: {
                runId: run.id,
                programId: program.id,
                companyId: companyId.toString(),
                userId: "user-1",
                requestUrl: "http://localhost/api/prospects/runs",
                mode: "live",
            },
        };
        return { companyId, program, run, event };
    }

    const debitsFor = (companyId: bigint) =>
        h.db
            .select()
            .from(tokenTransactions)
            .where(
                and(eq(tokenTransactions.companyId, companyId), eq(tokenTransactions.type, "debit"))
            );

    it("job shape: retried, and cancelled by a person's Stop", () => {
        expect(job.options.retries).toBe(2);
        expect(job.options.cancelOn).toEqual([
            { event: "distribution/run.cancel", match: "data.runId" },
        ]);
    });

    it.each([
        ["reusing recent research", false],
        ["asking for fresh research", true],
    ])(
        "G4: a research step re-executed after its result was lost (%s) neither researches nor bills again",
        async (_label, freshResearch) => {
            const { companyId, program, run, event } = await setUp("Prospects retry", {
                freshResearch,
            });
            const runner = stepRunner();
            runner.loseOnce.add("enrich-0");
            mockDebitOutcomes.length = 0;

            await expect(
                job.handler({ event, step: runner.step, attempt: 0 })
            ).rejects.toBeInstanceOf(LostBeforeReport);
            await runner.settle();
            const done = await job.handler({ event, step: runner.step, attempt: 1 });
            expect(done.status).toBe("completed");

            const prepared = runner.memo.get("prepare") as { candidateRelationshipIds: string[] };
            const first = prepared.candidateRelationshipIds[0]!;
            const shortlisted = prepared.candidateRelationshipIds.length;
            expect(shortlisted).toBeGreaterThanOrEqual(4);
            expect(runner.executions.get("enrich-0")).toBe(2);
            expect(runner.executions.get("prepare")).toBe(1);

            // The repeated step debits again, and the ledger says it was
            // charged already: one ledger row per company.
            expect(
                mockDebitOutcomes
                    .filter(d => d.referenceId === `${run.id}:${first}`)
                    .map(d => d.status)
            ).toEqual(["charged", "already_charged"]);
            const debits = await debitsFor(companyId);
            expect(debits.filter(d => d.referenceId === `${run.id}:${first}`)).toHaveLength(1);
            expect(debits).toHaveLength(shortlisted);
            // The run's credits are the ledger's.
            const finished = (await getRun(run.id, companyId))!;
            expect(finished.status).toBe("completed");
            expect(finished.creditsUsed).toBe(2_000 * shortlisted);
            // The timeline says the company was researched once.
            const researched = (await listEvents(companyId, first)).filter(
                e => e.type === "researched"
            );
            expect(researched).toHaveLength(1);
            // And still no duplicate companies or leads.
            const partners = await listPartners(companyId, { programId: program.id });
            expect(partners).toHaveLength(shortlisted);
        }
    );

    it("G4: a step repeated after its research was stored but before its debit charges exactly once", async () => {
        const { companyId, run, event } = await setUp("Prospects died before debit", {
            freshResearch: true,
        });
        const runner = stepRunner();
        runner.loseOnce.add("enrich-0");
        mockDebitOutcomes.length = 0;

        await expect(job.handler({ event, step: runner.step, attempt: 0 })).rejects.toBeInstanceOf(
            LostBeforeReport
        );
        await runner.settle();
        const prepared = runner.memo.get("prepare") as { candidateRelationshipIds: string[] };
        const first = prepared.candidateRelationshipIds[0]!;
        const reference = `${run.id}:${first}`;
        // The worker died after the dossier was stored and stamped, before its
        // debit landed: the ledger holds no row for this company.
        await h.db.delete(tokenTransactions).where(eq(tokenTransactions.referenceId, reference));

        const done = await job.handler({ event, step: runner.step, attempt: 1 });
        expect(done.status).toBe("completed");
        expect(runner.executions.get("enrich-0")).toBe(2);

        // The retry did not research again, but it did charge — once.
        const researched = (await listEvents(companyId, first)).filter(
            e => e.type === "researched"
        );
        expect(researched).toHaveLength(1);
        expect(mockDebitOutcomes.filter(d => d.referenceId === reference).at(-1)?.status).toBe(
            "charged"
        );
        const debits = await debitsFor(companyId);
        expect(debits.filter(d => d.referenceId === reference)).toHaveLength(1);
        expect(debits).toHaveLength(prepared.candidateRelationshipIds.length);
        const finished = (await getRun(run.id, companyId))!;
        expect(finished.creditsUsed).toBe(2_000 * prepared.candidateRelationshipIds.length);
    });

    it("G4: the same reference debited twice at once is charged once", async () => {
        const companyId = await newCompany(h.db, "Prospects debit race");
        const debit = () =>
            debitTokensOnce({
                companyId,
                amount: 2_000,
                service: "distribution_research",
                description: "Distribution research: Nordwind",
                referenceId: "run-1:rel-1",
            });
        const outcomes = await Promise.all([debit(), debit(), debit()]);
        expect(outcomes.map(o => o.status).sort()).toEqual([
            "already_charged",
            "already_charged",
            "charged",
        ]);
        expect(await debitsFor(companyId)).toHaveLength(1);
    });

    it("G5: a metered run is sized to what the balance covers, and charges only that", async () => {
        mockEnforced = true;
        const seed = await newCompany(h.db, "Prospects budget");
        await h.db.insert(tokenAccounts).values({ companyId: seed, balanceTokens: 3_000 });
        // The route's check: 3,000 credits pay for one company, not 25.
        expect(await runBudget(seed, "live")).toEqual({ affordable: true, maxCandidates: 1 });
        await h.db
            .update(tokenAccounts)
            .set({ balanceTokens: 1_999 })
            .where(eq(tokenAccounts.companyId, seed));
        expect((await runBudget(seed, "live")).affordable).toBe(false);

        const { companyId, run, event } = await setUp("Prospects broke", { maxCandidates: 1 });
        await h.db.insert(tokenAccounts).values({ companyId, balanceTokens: 3_000 });
        const runner = stepRunner();
        const done = await job.handler({ event, step: runner.step, attempt: 0 });
        expect(done.status).toBe("completed");
        expect(done.shortlisted).toBe(1);
        expect(done.enriched).toBe(1);
        expect(await debitsFor(companyId)).toHaveLength(1);
        const finished = (await getRun(run.id, companyId))!;
        expect(finished.creditsUsed).toBe(2_000);
        expect(finished.endReason).toBeNull();
    });

    it("G5: a refused debit ends the run as out of credits, and counts only what was charged", async () => {
        mockEnforced = true;
        // Sized for more than the balance covers (it was spent elsewhere after the run started).
        const { companyId, run, event } = await setUp("Prospects drained", { maxCandidates: 10 });
        await h.db.insert(tokenAccounts).values({ companyId, balanceTokens: 3_000 });

        const runner = stepRunner();
        const done = await job.handler({ event, step: runner.step, attempt: 0 });
        expect(done.shortlisted).toBeGreaterThanOrEqual(4);

        // The ledger accepted one debit; the balance never went below what it covers.
        const debits = await debitsFor(companyId);
        expect(debits).toHaveLength(1);
        const [account] = await h.db
            .select()
            .from(tokenAccounts)
            .where(eq(tokenAccounts.companyId, companyId));
        expect(account!.balanceTokens).toBe(1_000);

        // The run ended as "out of credits", claiming only what was charged.
        const finished = (await getRun(run.id, companyId))!;
        expect(finished.status).toBe("completed");
        expect(finished.endReason).toBe("out_of_credits");
        expect(finished.creditsUsed).toBe(2_000);
        const results = [...runner.memo.entries()]
            .filter(([id]) => id.startsWith("enrich-"))
            .map(([, r]) => r as { status: string; creditsDebited: number });
        expect(results.filter(r => r.creditsDebited > 0)).toHaveLength(1);
        // Known limit: the companies researched at the same time as the refused
        // one (one group, ENRICH_PARALLEL = 5) had already passed the balance
        // check. Sizing the run up front (`runBudget`) is what prevents this.
    });

    it("G5: once the balance is spent, the next company is not researched at all", async () => {
        mockEnforced = true;
        const { companyId, run, event } = await setUp("Prospects empty", { maxCandidates: 10 });
        // Nothing left: the balance check before research stops the first company.
        await h.db.insert(tokenAccounts).values({ companyId, balanceTokens: 0 });
        const runner = stepRunner();
        const done = await job.handler({ event, step: runner.step, attempt: 0 });
        expect(done.enriched).toBe(0);
        const results = [...runner.memo.entries()]
            .filter(([id]) => id.startsWith("enrich-"))
            .map(([, r]) => r as { status: string });
        expect(results.every(r => r.status === "skipped")).toBe(true);
        expect(await debitsFor(companyId)).toHaveLength(0);
        const finished = (await getRun(run.id, companyId))!;
        expect(finished.endReason).toBe("out_of_credits");
        expect(finished.creditsUsed).toBe(0);
    });

    it("G12: one company's persistent provider error is that company's result; the run completes", async () => {
        mockFailDomain = "canal-concept-stores.example";
        const { companyId, run, event } = await setUp("Prospects one bad company");
        const runner = stepRunner();
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const done = await job.handler({ event, step: runner.step, attempt: 0 });
        warn.mockRestore();
        expect(done.status).toBe("completed");

        const prepared = runner.memo.get("prepare") as { candidateRelationshipIds: string[] };
        const total = prepared.candidateRelationshipIds.length;
        const finished = (await getRun(run.id, companyId))!;
        expect(finished.status).toBe("completed");
        expect(finished.errorMessage).toBeNull();
        expect(finished.summary!.unresearched).toBe(1);
        expect(finished.summary!.enriched).toBe(total - 1);
        // Only the companies researched are charged, and the run says so.
        expect((await debitsFor(companyId)).length).toBe(total - 1);
        expect(finished.creditsUsed).toBe(2_000 * (total - 1));
    });

    it("G12: a company's step that keeps failing is retried, then recorded as not researched", async () => {
        mockStepThrows = true;
        const { companyId, run, event } = await setUp("Prospects step keeps failing", {
            maxCandidates: 3,
        });
        const runner = stepRunner();
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        // Earlier attempts throw, so Inngest retries a passing error.
        for (const attempt of [0, 1]) {
            await expect(job.handler({ event, step: runner.step, attempt })).rejects.toThrow(
                "connection terminated unexpectedly"
            );
            await runner.settle();
        }
        const done = await job.handler({ event, step: runner.step, attempt: 2 });
        warn.mockRestore();
        expect(done.status).toBe("completed");
        const finished = (await getRun(run.id, companyId))!;
        expect(finished.status).toBe("completed");
        expect(finished.summary!.unresearched).toBe(done.shortlisted);
        expect(finished.creditsUsed).toBe(0);
    });
});
