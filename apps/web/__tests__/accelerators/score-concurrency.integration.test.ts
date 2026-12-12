/**
 * Score under concurrency, on the real scheduler and a real pool (review
 * finding A1, December 2026). Score used to hold a pooled transaction and an
 * advisory lock while the scheduler took more connections from the same pool
 * and waited on the Inngest publish: ten overlapping clicks in one process
 * took all ten connections and waited on each other for good, and every other
 * query in the process queued behind them. Now the scheduler refuses a second
 * live job in its own transaction, the publish runs after commit holding no
 * connection, and the pool's sessions carry server-side timeouts.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { sql } from "drizzle-orm";

import { configureDatabase, createDb, type Db, type DbClient } from "@launchstack/store/client";
import { company } from "@launchstack/store/schema";
import { CatalogueProgramSchema, type CatalogueProgram } from "@launchstack/pipelines/accelerators";
import { importCatalogue } from "@launchstack/pipelines/accelerators/db";
import {
    applyFactEdit,
    createEmptyMetadata,
    saveProfileLocked,
} from "@launchstack/pipelines/company-metadata";
import {
    createScheduler,
    createWorkflowRegistry,
    schedulerClient,
    type RunPublisher,
    type Scheduler,
    type SchedulerClient,
} from "@launchstack/scheduler";

import { env } from "~/env";
import { fitScoreWorkflow } from "~/server/accelerators/fit-workflow";
import { matchPrograms } from "~/server/accelerators/service";

import {
    createFounderWeeklyReviewTestDatabase,
    type FounderWeeklyReviewTestDatabase,
} from "../founderWeeklyReview/testDb";
import { makeWorkspaceContext } from "../helpers/workspace-context";

let mockActiveDb: DbClient | null = null;
jest.mock("~/server/db", () => ({
    get db() {
        if (!mockActiveDb) throw new Error("test database not ready");
        return mockActiveDb;
    },
}));
jest.mock("~/lib/storage", () => ({ uploadFile: jest.fn() }));
jest.mock("~/server/services/document-upload", () => ({ processDocumentUpload: jest.fn() }));
jest.mock("~/server/inngest/client", () => ({ inngest: { send: jest.fn() } }));
let mockScheduler: SchedulerClient | null = null;
jest.mock("~/server/scheduler", () => ({
    getScheduler: () => {
        if (!mockScheduler) throw new Error("scheduler not ready");
        return mockScheduler;
    },
}));
jest.mock("@launchstack/llm/embeddings", () => ({
    ...jest.requireActual("@launchstack/llm/embeddings"),
    generateEmbeddings: async (texts: string[]) => ({
        embeddings: texts.map(text =>
            Array.from({ length: 1536 }, (_, i) => ((text.length + i) % 8) / 8)
        ),
    }),
}));
jest.mock("~/server/notes/embedding-config", () => ({
    ...jest.requireActual("~/server/notes/embedding-config"),
    resolveEmbeddingConfig: () => ({
        apiKey: "test",
        baseURL: "https://embeddings.test/v1",
        model: "embedding-fixture",
    }),
}));

const describeDb = process.env.LAUNCHSTACK_TEST_DATABASE_URL ? describe : describe.skip;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Inngest's send answering in 0.3 s (the publish timeout is 15 s). */
const slowInngest = (): RunPublisher => ({
    async publish() {
        await sleep(300);
    },
    async cancel() {},
});

describeDb("Accelerators Score under concurrency (A1)", () => {
    jest.setTimeout(120_000);
    const registry = createWorkflowRegistry([fitScoreWorkflow]);
    let fixture: FounderWeeklyReviewTestDatabase;
    let url: string;
    let program: CatalogueProgram;
    let previousMode: typeof env.server.DEPLOYMENT_MODE;
    let pool: Db | null = null;
    let scheduler: Scheduler;

    beforeAll(async () => {
        fixture = await createFounderWeeklyReviewTestDatabase();
        const parsed = new URL(process.env.LAUNCHSTACK_TEST_DATABASE_URL!);
        parsed.pathname = `/${fixture.databaseName}`;
        url = parsed.toString();
        previousMode = env.server.DEPLOYMENT_MODE;
        env.server.DEPLOYMENT_MODE = "cloud";
        configureDatabase(fixture.db);
        program = CatalogueProgramSchema.parse(
            JSON.parse(
                await readFile(
                    join(
                        __dirname,
                        "../../../../fixtures/accelerators/programs/abovea-startup-accelerator.json"
                    ),
                    "utf8"
                )
            )
        );
        await importCatalogue([program]);
    });

    beforeEach(async () => {
        // What production builds: postgres.js with max 10 and no other settings.
        pool = createDb({ url, maxConnections: 10 });
        scheduler = createScheduler({ db: pool.db, registry, publisher: slowInngest() });
        configureDatabase(pool.db);
        mockActiveDb = pool.db;
        mockScheduler = schedulerClient(scheduler);
        // A running process has already read the database clock.
        await scheduler.jobs.list({ companyId: 1n, subapp: "accelerators", limit: 1 });
    });

    afterEach(async () => {
        await pool?.client.end({ timeout: 0 });
        pool = null;
    });

    afterAll(async () => {
        env.server.DEPLOYMENT_MODE = previousMode;
        mockActiveDb = null;
        mockScheduler = null;
        await fixture?.close();
    });

    async function newCompany(name: string) {
        const [row] = await fixture.db
            .insert(company)
            .values({ name: `${name} ${randomUUID().slice(0, 8)}`, numberOfEmployees: "1" })
            .returning({ id: company.id });
        const companyId = BigInt(row!.id);
        const metadata = createEmptyMetadata(String(companyId));
        applyFactEdit(metadata, {
            path: "company.description",
            value: "We build a software product for growing companies.",
        });
        await saveProfileLocked(
            companyId,
            () => ({ metadata, diff: { added: [], updated: [], deprecated: [] } }),
            { changedBy: "regression-author" }
        );
        return companyId;
    }

    const memberOf = (companyId: bigint) =>
        makeWorkspaceContext({ companyId, authUserId: "regression-author", role: "owner" });

    function click(companyId: bigint): Promise<string> {
        return matchPrograms(memberOf(companyId), [program.id]).then(
            () => "started",
            (error: { status?: number; code?: string; message?: string }) =>
                error.status === 409 ? `409 ${error.code}` : `failed: ${error.message}`
        );
    }

    async function settleWithin<T>(work: Promise<T>, ms: number): Promise<T | "hung"> {
        return Promise.race([work, sleep(ms).then(() => "hung" as const)]);
    }

    async function poolAnswers(db: Db): Promise<string> {
        return settleWithin(
            db.db.execute(sql`SELECT 1`).then(() => "ran"),
            3_000
        );
    }

    it("any number of simultaneous clicks in one workspace start exactly one run; the rest get 409", async () => {
        const companyId = await newCompany("Same workspace");
        const settled = await settleWithin(
            Promise.all(Array.from({ length: 16 }, () => click(companyId))),
            15_000
        );
        expect(settled).not.toBe("hung");
        const outcomes = settled as string[];
        expect(outcomes.filter(outcome => outcome === "started")).toHaveLength(1);
        expect(outcomes.filter(outcome => outcome === "409 run_in_progress")).toHaveLength(15);
        expect(await poolAnswers(pool!)).toBe("ran");

        const jobs = await scheduler.jobs.list({
            companyId,
            subapp: "accelerators",
            status: "active",
            limit: 5,
        });
        expect(jobs).toHaveLength(1);
        const runs = await scheduler.runs.list({ companyId, limit: 5 });
        expect(runs).toHaveLength(1);
        expect(runs[0]!.jobId).toBe(jobs[0]!.id);

        // The next click while that run is live is refused the same way.
        await expect(click(companyId)).resolves.toBe("409 run_in_progress");
    });

    it("more simultaneous clicks than the pool has connections, across workspaces, all start and leave the pool usable", async () => {
        const companies = await Promise.all(
            Array.from({ length: 14 }, (_, i) => newCompany(`Pool ${i}`))
        );
        const settled = await settleWithin(
            Promise.all(
                companies.map((companyId, i) => sleep(i * 10).then(() => click(companyId)))
            ),
            20_000
        );
        expect(settled).toEqual(Array(14).fill("started"));
        expect(await poolAnswers(pool!)).toBe("ran");

        const [server] = (await fixture.db.execute(sql`
            SELECT
                (SELECT count(*)::int FROM pg_stat_activity
                  WHERE datname = current_database() AND state = 'idle in transaction') AS idle_in_tx,
                (SELECT count(*)::int FROM pg_locks l JOIN pg_database d ON d.oid = l.database
                  WHERE d.datname = current_database() AND l.locktype = 'advisory' AND l.granted) AS advisory_locks
        `)) as unknown as { idle_in_tx: number; advisory_locks: number }[];
        expect(server).toEqual({ idle_in_tx: 0, advisory_locks: 0 });
    });

    it("every session of the pool carries a statement and an idle-in-transaction timeout", async () => {
        const [settings] = (await pool!.db.execute(sql`
            SELECT current_setting('statement_timeout') AS statement_timeout,
                   current_setting('idle_in_transaction_session_timeout') AS idle_timeout
        `)) as unknown as { statement_timeout: string; idle_timeout: string }[];
        expect(settings).toEqual({ statement_timeout: "2min", idle_timeout: "1min" });
    });
});
