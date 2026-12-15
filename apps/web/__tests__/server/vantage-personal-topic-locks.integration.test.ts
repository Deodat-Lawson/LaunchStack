import { sql } from "drizzle-orm";
import { company, document } from "@launchstack/store/schema";
import type { DbClient } from "@launchstack/store/client";
import { createFounderWeeklyReviewTestDatabase } from "../founderWeeklyReview/testDb";
import { createWeeklyReviewAuthority } from "~/server/vantage/weekly-review-authority";
import { createWeeklyReviewQuery } from "~/server/vantage/weekly-review-query";
import type { WeeklyReviewDatabase } from "~/server/vantage/weekly-review-types";
import { POST } from "~/app/api/vantage/reviews/context/topics/route";

let mockActiveDb: DbClient;
let mockAuthority: ReturnType<typeof createWeeklyReviewAuthority>;
let mockCompanyId: string;
jest.mock("~/server/db", () => ({
    get db() {
        return mockActiveDb;
    },
}));
jest.mock("~/server/vantage/weekly-review-service", () => ({
    weeklyReviewServices: () => ({ authority: mockAuthority }),
}));
jest.mock("~/app/api/vantage/reviews/_http", () => ({
    reviewActor: async () => ({
        ok: true,
        actor: { companyId: mockCompanyId, userId: "watch-owner" },
    }),
    reviewError: (error: { status?: number; code?: string }) =>
        new Response(JSON.stringify({ error: error.code }), { status: error.status ?? 503 }),
}));

const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

describeDb("personal-topic watch and folder locks", () => {
    jest.setTimeout(120_000);
    let test: Awaited<ReturnType<typeof createFounderWeeklyReviewTestDatabase>>;

    beforeAll(async () => {
        test = await createFounderWeeklyReviewTestDatabase();
        mockActiveDb = test.db;
        const [row] = await test.db
            .insert(company)
            .values({ name: "Watch lock fixture", numberOfEmployees: "1" })
            .returning();
        mockCompanyId = String(row!.id);
        await test.db.execute(sql`
            INSERT INTO pdr_ai_v2_settings_values(company_id,scope_type,scope_id,key,value)
            VALUES(${mockCompanyId}::bigint,'workspace','','labs.betaApps','true'::jsonb)
        `);
    });

    afterAll(async () => {
        await test?.close();
    });

    it.each(["rename", "delete"] as const)(
        "saves a watch while an independent folder %s waits before taking the epoch",
        async operation => {
            const { createFolder, renameFolder, deleteFolder } = await import("~/server/folders");
            const path = "Watched " + operation;
            mockActiveDb = test.db;
            await createFolder(BigInt(mockCompanyId), path);
            const [source] = await test.db
                .insert(document)
                .values({
                    companyId: BigInt(mockCompanyId),
                    url: "local://watch-" + operation,
                    title: "Watched source",
                    category: path,
                })
                .returning();
            const watcher = await test.createSession();
            const mover = await test.createSession();
            const [watchBackend] = await watcher.db.execute<{ pid: number }>(
                sql`SELECT pg_backend_pid() AS pid`
            );
            const [moveBackend] = await mover.db.execute<{ pid: number }>(
                sql`SELECT pg_backend_pid() AS pid`
            );
            let markDocumentLocked!: () => void;
            const documentLocked = new Promise<void>(resolve => {
                markDocumentLocked = resolve;
            });
            let releaseWatch!: () => void;
            const watchReleased = new Promise<void>(resolve => {
                releaseWatch = resolve;
            });
            const statements: string[] = [];
            const database: WeeklyReviewDatabase = {
                transaction: work =>
                    watcher.db.transaction(async tx => {
                        const query = createWeeklyReviewQuery(tx);
                        const observed: typeof query = async (text, parameters) => {
                            statements.push(text);
                            const rows = await query(text, parameters);
                            if (text.includes("FOR KEY SHARE")) {
                                markDocumentLocked();
                                await watchReleased;
                            }
                            return rows;
                        };
                        observed.executor = tx;
                        return work(observed);
                    }),
            };
            mockAuthority = createWeeklyReviewAuthority(database, async () => ({
                companyId: mockCompanyId,
                userId: "watch-owner",
                role: "member",
                canRead: true,
                canMutate: true,
                documentScope: { kind: "everything" },
            }));
            let callbackReached = false;
            let save: ReturnType<typeof POST> | undefined;
            let move: Promise<unknown> | undefined;
            let watchdog: ReturnType<typeof setTimeout> | undefined;
            try {
                const concurrent = async () => {
                    save = POST(
                        new Request("http://localhost/api/vantage/reviews/context/topics", {
                            method: "POST",
                            body: JSON.stringify({
                                title: "Watch " + operation,
                                status: "active",
                                openQuestions: [],
                                decisionChangers: [],
                                keywords: [],
                                people: [],
                                metrics: [],
                                watches: [String(source!.id)],
                            }),
                        })
                    );
                    void save.catch(() => {});
                    await documentLocked;
                    mockActiveDb = mover.db;
                    const onMove = async () => {
                        callbackReached = true;
                    };
                    move =
                        operation === "rename"
                            ? renameFolder(BigInt(mockCompanyId), path, path + " moved", onMove)
                            : deleteFolder(BigInt(mockCompanyId), path, onMove);
                    void move.catch(() => {});
                    let blocked = false;
                    const deadline = Date.now() + 5000;
                    while (!blocked) {
                        if (Date.now() >= deadline) throw Error("folder did not wait for watch");
                        const [state] = await test.db.execute<{ blocked: boolean }>(
                            sql`SELECT ${watchBackend!.pid}=ANY(pg_blocking_pids(${moveBackend!.pid})) AS blocked`
                        );
                        blocked = state!.blocked;
                    }
                    expect(callbackReached).toBe(false);
                    expect(statements.some(text => text.includes("weekly_review_epochs"))).toBe(
                        false
                    );
                    releaseWatch();
                    const [response] = await Promise.all([save, move]);
                    expect(response.status).toBe(200);
                    const result = (await response.json()) as { id: string };
                    const watches = await test.db.execute(sql`
                        SELECT document_id FROM pdr_ai_v2_vantage_personal_topic_watches
                        WHERE topic_id=${result.id}::uuid AND company_id=${mockCompanyId}::bigint
                    `);
                    expect(watches.map(row => String(row.document_id))).toEqual([
                        String(source!.id),
                    ]);
                    const tuple = statements.findIndex(text => text.includes("FOR KEY SHARE"));
                    const fence = statements.findIndex(
                        text => text.includes("vantage_source_fences") && text.includes("FOR SHARE")
                    );
                    const epoch = statements.findIndex(
                        text => text.includes("weekly_review_epochs") && text.includes("FOR SHARE")
                    );
                    expect(tuple).toBeGreaterThanOrEqual(0);
                    expect(fence).toBeGreaterThan(tuple);
                    expect(epoch).toBeGreaterThan(fence);
                };
                await Promise.race([
                    concurrent(),
                    new Promise<never>((_, reject) => {
                        watchdog = setTimeout(
                            () => reject(Error("watch/folder lock watchdog")),
                            10_000
                        );
                    }),
                ]);
            } finally {
                if (watchdog) clearTimeout(watchdog);
                releaseWatch();
                await Promise.allSettled([save, move]);
                mockActiveDb = test.db;
                await Promise.all([watcher.close(), mover.close()]);
            }
        }
    );
});
