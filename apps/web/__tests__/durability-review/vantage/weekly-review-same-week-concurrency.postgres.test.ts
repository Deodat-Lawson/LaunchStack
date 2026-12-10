/**
 * Review proof (Vantage idempotency/concurrency/cost): the weekly-review
 * idempotency key is per click (api.ts `reviewKey()` mints a UUID per
 * `generate` call), and nothing serialises generation per (company, owner,
 * week). Two requests for the same week — a second tab, or a retry after the
 * NDJSON stream dropped while the first run continues server-side — both reach
 * generation AND judge dispatch; the loser only learns at activation.
 *
 * Uses the real migrated tables of the review database (no FK to companies),
 * scoped to a random company id and cleaned up afterwards:
 *   LS_VANTAGE_REVIEW_PG_URL=postgresql://postgres:postgres@127.0.0.1:5432/ls_vantage_review
 */
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { createWeeklyReviewRepository } from "~/server/vantage/weekly-review-repository";
import type { TopicManifest } from "~/server/vantage/weekly-review-topic-types";
import type {
    AssertWeeklyReviewAuthority,
    WeeklyReviewDatabase,
    WeeklyReviewQuery,
} from "~/server/vantage/weekly-review-types";

const reviewUrl = [process.env.LS_VANTAGE_REVIEW_PG_URL, process.env.TEST_DATABASE_URL].find(
    value => !!value && new URL(value).pathname === "/ls_vantage_review"
);

(reviewUrl ? describe : describe.skip)(
    "Weekly review: same-week concurrent runs (review proof)",
    () => {
        let sql: ReturnType<typeof postgres>;
        let database: WeeklyReviewDatabase;
        const companyId = String(9_000_000_000_000 + Math.floor(Math.random() * 1_000_000_000));
        const actor = { companyId, userId: "zz-review-owner", authorityEpoch: "1" };
        const week = "2026-11-30";
        const authority: AssertWeeklyReviewAuthority = jest.fn(async () => undefined);
        const manifest = (): TopicManifest => ({
            week,
            cutoff: "2026-12-06T23:59:59.000Z",
            asOf: "2026-12-07T09:00:00.000Z",
            epoch: "1",
            expectedActiveId: null,
            configuration: {
                provider: "configured",
                scoped: false,
                evidenceStrategy: "live+backfill",
            },
            revisions: { policy: 1, preference: 1, role: null },
            topics: [],
            fixed: [],
            fixedDependencies: [],
            offered: [],
            lane: [],
            carryover: "unavailable",
        });

        beforeAll(async () => {
            sql = postgres(reviewUrl!, { max: 6, idle_timeout: 0, onnotice: () => {} });
            database = {
                async transaction<T>(work: (query: WeeklyReviewQuery) => Promise<T>): Promise<T> {
                    return (await sql.begin(async tx =>
                        work(async (text, args = []) => {
                            // Bind strings as text like the app's driver; otherwise postgres.js
                            // JSON-encodes an already serialized $n::jsonb string twice.
                            const bindings = args.map(value =>
                                typeof value === "string" ? tx.typed(value, 25) : value
                            );
                            return [...(await tx.unsafe(text, bindings as never[]))];
                        })
                    )) as T;
                },
            };
        });
        afterAll(async () => {
            if (!sql) return;
            await sql`DELETE FROM pdr_ai_v2_vantage_weekly_review_active WHERE company_id=${companyId}`;
            await sql`DELETE FROM pdr_ai_v2_vantage_weekly_review_runs WHERE company_id=${companyId}`;
            await sql.end();
        });

        test("two keys for the same week both reserve, explore, freeze and dispatch generation and judge", async () => {
            const repository = createWeeklyReviewRepository(database, authority);
            const [idA, idB] = [randomUUID(), randomUUID()];
            // Tab A and tab B (or: stream dropped, user pressed Generate again).
            const reservations = await Promise.all([
                repository.reserveTopic(actor, "tab-a-" + randomUUID(), idA, manifest()),
                repository.reserveTopic(actor, "tab-b-" + randomUUID(), idB, manifest()),
            ]);
            expect(reservations.map(r => r.created)).toEqual([true, true]);

            // Both claim the (paid) exploration stage: the only guard is the active pointer.
            const deadlines = await Promise.all([
                repository.claimExploration(actor, idA),
                repository.claimExploration(actor, idB),
            ]);
            expect(deadlines.every(Number.isFinite)).toBe(true);

            const freeze = (id: string) =>
                repository.freezeTopic(actor, id, async () => ({
                    input: {
                        candidateId: id,
                        week,
                        asOf: "2026-12-07T09:00:00.000Z",
                        sources: [],
                    } as never,
                    dependencies: [],
                    summary: { outcome: "frozen" } as never,
                }));
            await Promise.all([freeze(idA), freeze(idB)]);
            const hashes = Object.fromEntries(
                (
                    await sql`SELECT id::text,snapshot_hash FROM pdr_ai_v2_vantage_weekly_review_runs
                    WHERE company_id=${companyId}`
                ).map(row => [row.id, String(row.snapshot_hash)])
            );

            // Both pass the generation linearisation point concurrently (expectedActiveId=null for both).
            await Promise.all([
                repository.authorizeDispatch(actor, idA, "generation", null, hashes[idA]),
                repository.authorizeDispatch(actor, idB, "generation", null, hashes[idB]),
            ]);
            const inFlight =
                await sql`SELECT count(*)::int AS n FROM pdr_ai_v2_vantage_weekly_review_runs
            WHERE company_id=${companyId} AND week_start=${week} AND status='reserved' AND generation_dispatched`;
            expect(inFlight[0]).toEqual({ n: 2 });

            // A wins and activates (the pointer write accept() performs at its end).
            await sql`INSERT INTO pdr_ai_v2_vantage_weekly_review_active(company_id,owner_id,week_start,run_id)
            VALUES(${companyId},${actor.userId},${week},${idA})`;

            // B is NOT stopped before its judge call: judge dispatch does not compare the pointer.
            await expect(
                repository.authorizeDispatch(actor, idB, "judge", null, hashes[idB])
            ).resolves.toBeUndefined();

            // Only at activation, after generation + judge spend, does B lose.
            await expect(
                repository.accept(actor, idB, {
                    report: {},
                    evidence: {},
                    expectedActiveId: null,
                    deadlineAt: Date.now() + 60_000,
                })
            ).rejects.toMatchObject({ code: "active_review_changed" });
        });
    }
);
