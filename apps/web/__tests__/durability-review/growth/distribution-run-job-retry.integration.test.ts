/**
 * Growth review — the live Prospects job's research steps and the ledger (G4, G5).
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
jest.mock("~/server/deployment", () => ({
    ...jest.requireActual<object>("~/server/deployment"),
    isMeteringEnforced: () => mockEnforced,
}));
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
import { and, eq } from "drizzle-orm";

import {
    createProgram,
    createRun,
    getRun,
    listEvents,
    listPartners,
} from "@launchstack/pipelines/distribution/db";

import { distributionRunJob } from "~/server/inngest/functions/distributionRun";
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
    });

    async function setUp(label: string) {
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
            options: { maxCandidates: 10, mode: "live" },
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

    it("job shape: one retry, no cancelOn", () => {
        expect(job.options.retries).toBe(1);
        expect(job.options.cancelOn).toBeUndefined();
    });

    it("G4: a research step re-executed after its result was lost researches again and bills twice", async () => {
        const { companyId, program, run, event } = await setUp("Prospects retry");
        const runner = stepRunner();
        runner.loseOnce.add("enrich-0");

        await expect(job.handler({ event, step: runner.step, attempt: 0 })).rejects.toBeInstanceOf(
            LostBeforeReport
        );
        await runner.settle();
        const done = await job.handler({ event, step: runner.step, attempt: 1 });
        expect(done.status).toBe("completed");

        const prepared = runner.memo.get("prepare") as { candidateRelationshipIds: string[] };
        const first = prepared.candidateRelationshipIds[0]!;
        const shortlisted = prepared.candidateRelationshipIds.length;
        expect(shortlisted).toBeGreaterThanOrEqual(4);
        expect(runner.executions.get("enrich-0")).toBe(2);
        expect(runner.executions.get("prepare")).toBe(1);

        // Two ledger rows carry the same reference: nothing dedupes on it.
        const debits = await debitsFor(companyId);
        const forFirst = debits.filter(d => d.referenceId === `${run.id}:${first}`);
        expect(forFirst).toHaveLength(2);
        expect(debits).toHaveLength(shortlisted + 1);
        // The run's own counter double-counts the same company too.
        const finished = (await getRun(run.id, companyId))!;
        expect(finished.status).toBe("completed");
        expect(finished.creditsUsed).toBe(2_000 * (shortlisted + 1));
        // And the timeline says the company was researched twice in one run.
        const researched = (await listEvents(companyId, first)).filter(
            e => e.type === "researched"
        );
        expect(researched).toHaveLength(2);
        // What *is* idempotent: no duplicate companies or leads.
        const partners = await listPartners(companyId, { programId: program.id });
        expect(partners).toHaveLength(shortlisted);
    });

    it("G5: with metering enforced, a refused debit does not stop research; the run reports credits never charged", async () => {
        mockEnforced = true;
        const { companyId, run, event } = await setUp("Prospects broke");
        // Enough to pass the route's 3,000-credit pre-check, enough for one company.
        await h.db.insert(tokenAccounts).values({ companyId, balanceTokens: 3_000 });

        const runner = stepRunner();
        const done = await job.handler({ event, step: runner.step, attempt: 0 });
        expect(done.status).toBe("completed");
        const shortlisted = done.shortlisted;
        expect(shortlisted).toBeGreaterThanOrEqual(4);
        // Every company was researched (model + page reads spent) ...
        expect(done.enriched).toBe(shortlisted);

        // ... but the ledger accepted exactly one debit; the rest returned null silently.
        const debits = await debitsFor(companyId);
        expect(debits).toHaveLength(1);
        const [account] = await h.db
            .select()
            .from(tokenAccounts)
            .where(eq(tokenAccounts.companyId, companyId));
        expect(account!.balanceTokens).toBe(1_000);

        // The run row claims every company was charged.
        const finished = (await getRun(run.id, companyId))!;
        expect(finished.creditsUsed).toBe(2_000 * shortlisted);
        const results = [...runner.memo.entries()]
            .filter(([id]) => id.startsWith("enrich-"))
            .map(([, r]) => r as { creditsDebited: number });
        expect(results.every(r => r.creditsDebited === 2_000)).toBe(true);
    });
    it("G12: one company's persistent provider error fails the whole run after others were billed", async () => {
        mockFailDomain = "canal-concept-stores.example";
        const { companyId, run, event } = await setUp("Prospects one bad company");
        const runner = stepRunner();
        // Inngest: the failing step is tried twice (retries: 1), then the function fails.
        const first = await job.handler({ event, step: runner.step, attempt: 0 }).catch(e => e);
        await runner.settle();
        const second = await job.handler({ event, step: runner.step, attempt: 1 }).catch(e => e);
        await runner.settle();
        expect((second as Error).message).toMatch(/^429 Too Many Requests/);
        expect((first as Error).message).toBe((second as Error).message);
        const onFailure = (
            job.options as unknown as {
                onFailure: (a: { error: Error; event: unknown }) => Promise<void>;
            }
        ).onFailure;
        await onFailure({ error: second as Error, event: { data: { event } } });

        const prepared = runner.memo.get("prepare") as { candidateRelationshipIds: string[] };
        const total = prepared.candidateRelationshipIds.length;
        const researched = [...runner.memo.keys()].filter(k => k.startsWith("enrich-"));
        expect(researched.length).toBeGreaterThan(0);
        expect(researched.length).toBeLessThan(total);

        const finished = (await getRun(run.id, companyId))!;
        expect(finished.status).toBe("failed");
        expect(finished.summary).toBeNull(); // no sources/shortlist/fit-check numbers kept
        expect(finished.errorMessage).toMatch(/^429 Too Many Requests/); // raw provider text
        // The companies that did finish were charged, the run reads as failed.
        expect((await debitsFor(companyId)).length).toBe(researched.length);
        expect(finished.creditsUsed).toBe(2_000 * researched.length);
    });
});
