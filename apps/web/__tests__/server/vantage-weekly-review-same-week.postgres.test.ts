/**
 * Regression tests from the December 2026 agentic durability review (Vantage):
 *
 * - V2: one live weekly-review run per (company, owner, week). A second key for the
 *   same week (a second tab, or Generate pressed again after the NDJSON stream dropped)
 *   is refused at reservation with the live run's id, before exploration, generation
 *   or the Judge can be paid for twice.
 * - V4: an overdue reservation (its web process died) is expired by the worker's sweep,
 *   and its unsettled model attempt is settled and metered at an estimate.
 * - V8: activation compares the active pointer's version, not only its value, so a
 *   restore to another report and back still counts as a change.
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

(reviewUrl ? describe : describe.skip)("Weekly review: one live run per week", () => {
    let sql: ReturnType<typeof postgres>;
    let database: WeeklyReviewDatabase;
    const recordAiUsage = jest.fn(async () => undefined);
    const companyId = String(9_000_000_000_000 + Math.floor(Math.random() * 1_000_000_000));
    const actor = { companyId, userId: "zz-review-owner", authorityEpoch: "1" };
    const authority: AssertWeeklyReviewAuthority = jest.fn(async () => undefined);
    let weekOffset = 0;
    // Each test owns its own week, so reservations from one cannot block another.
    const nextWeek = () => {
        const day = new Date(Date.UTC(2026, 10, 30 - 7 * weekOffset++));
        return day.toISOString().slice(0, 10);
    };
    const manifest = (week: string, expectedActiveId: string | null = null): TopicManifest => ({
        week,
        cutoff: "2026-12-06T23:59:59.000Z",
        asOf: "2026-12-07T09:00:00.000Z",
        epoch: "1",
        expectedActiveId,
        configuration: { provider: "configured", scoped: false, evidenceStrategy: "live+backfill" },
        revisions: { policy: 1, preference: 1, role: null },
        topics: [],
        fixed: [],
        fixedDependencies: [],
        offered: [],
        lane: [],
        carryover: "unavailable",
    });
    /** Make a reservation look abandoned: nothing dispatched for long, deadline long past. */
    const age = (id: string) =>
        sql`UPDATE pdr_ai_v2_vantage_weekly_review_runs
            SET created_at=now()-interval '1 hour', last_dispatch_at=now()-interval '1 hour',
                exploration_dispatched=true, exploration_deadline_at=now()-interval '1 hour'
            WHERE id=${id}`;
    const statusOf = async (id: string) =>
        (
            await sql`SELECT status,failure_code FROM pdr_ai_v2_vantage_weekly_review_runs WHERE id=${id}`
        )[0];

    beforeAll(async () => {
        sql = postgres(reviewUrl!, { max: 6, idle_timeout: 0, onnotice: () => {} });
        database = {
            async transaction<T>(work: (query: WeeklyReviewQuery) => Promise<T>): Promise<T> {
                return (await sql.begin(async tx => {
                    const query: WeeklyReviewQuery = async (text, args = []) => {
                        // Bind strings as text like the app's driver; otherwise postgres.js
                        // JSON-encodes an already serialized $n::jsonb string twice.
                        const bindings = args.map(value =>
                            typeof value === "string" ? tx.typed(value, 25) : value
                        );
                        return [...(await tx.unsafe(text, bindings as never[]))];
                    };
                    query.recordAiUsage = recordAiUsage;
                    return work(query);
                })) as T;
            },
        };
    });
    afterAll(async () => {
        if (!sql) return;
        await sql`DELETE FROM pdr_ai_v2_vantage_weekly_review_activation_events WHERE company_id=${companyId}`;
        await sql`DELETE FROM pdr_ai_v2_vantage_weekly_review_active WHERE company_id=${companyId}`;
        await sql`DELETE FROM pdr_ai_v2_vantage_weekly_review_runs WHERE company_id=${companyId}`;
        await sql.end();
    });

    test("V2: a second key for the same week is refused with the live run's id", async () => {
        const repository = createWeeklyReviewRepository(database, authority);
        const week = nextWeek();
        const [idA, idB] = [randomUUID(), randomUUID()];
        const [keyA, keyB] = ["tab-a-" + randomUUID(), "tab-b-" + randomUUID()];
        // Tab A and tab B (or: stream dropped, user pressed Generate again with a new key).
        const results = await Promise.allSettled([
            repository.reserveTopic(actor, keyA, idA, manifest(week)),
            repository.reserveTopic(actor, keyB, idB, manifest(week)),
        ]);
        const won = results.flatMap(r => (r.status === "fulfilled" ? [r.value] : []));
        const lost = results.flatMap(r => (r.status === "rejected" ? [r.reason] : []));
        expect(won).toHaveLength(1);
        expect(won[0]!.created).toBe(true);
        expect(lost).toHaveLength(1);
        expect(lost[0]).toMatchObject({ code: "review_in_progress", runId: won[0]!.id });

        // Only one run of the week was reserved, so only one can explore and generate.
        const reserved =
            await sql`SELECT count(*)::int AS n FROM pdr_ai_v2_vantage_weekly_review_runs
            WHERE company_id=${companyId} AND week_start=${week} AND status='reserved'`;
        expect(reserved[0]).toEqual({ n: 1 });

        // The winner's own key replays its run (the client reattaches with it)...
        const winnerKey = won[0]!.id === idA ? keyA : keyB;
        await expect(
            repository.reserveTopic(actor, winnerKey, randomUUID(), manifest(week))
        ).resolves.toEqual({ id: won[0]!.id, status: "reserved", created: false });
        // ...and the live run is visible to a request that has not reserved yet.
        await expect(repository.liveRun(actor, week)).resolves.toBe(won[0]!.id);

        // Once that run ends, the week is free for a new key.
        await repository.fail(actor, won[0]!.id, "candidate_not_admitted", {
            code: "candidate_not_admitted",
            stage: "prepare",
            statusClass: "validation",
        } as never);
        await expect(repository.liveRun(actor, week)).resolves.toBeNull();
        const next = await repository.reserveTopic(
            actor,
            "tab-c-" + randomUUID(),
            randomUUID(),
            manifest(week)
        );
        expect(next.created).toBe(true);
    });

    test("V2: an overdue reservation does not hold the week; it is expired on the way", async () => {
        const repository = createWeeklyReviewRepository(database, authority);
        const week = nextWeek();
        const stale = randomUUID();
        await repository.reserveTopic(actor, "dead-" + randomUUID(), stale, manifest(week));
        await age(stale);
        await expect(repository.liveRun(actor, week)).resolves.toBeNull();
        const fresh = await repository.reserveTopic(
            actor,
            "fresh-" + randomUUID(),
            randomUUID(),
            manifest(week)
        );
        expect(fresh.created).toBe(true);
        expect(await statusOf(stale)).toEqual({
            status: "failed",
            failure_code: "dispatch_uncertain_expired",
        });
    });

    test("V4: the worker sweep expires an overdue reservation and meters its unsettled attempt", async () => {
        const repository = createWeeklyReviewRepository(database, authority);
        const week = nextWeek();
        const id = randomUUID();
        await repository.reserveTopic(actor, "restart-" + randomUUID(), id, manifest(week));
        // The web process reserved a generation attempt, sent it, and restarted before settling.
        const attemptId = randomUUID();
        await sql`INSERT INTO pdr_ai_v2_vantage_weekly_review_provider_attempts
            (id,run_id,company_id,owner_id,stage,attempt_ordinal,message_bytes,reserved_maximum_usd)
            VALUES (${attemptId},${id},${companyId},${actor.userId},'exploration',1,4000,0.25)`;
        await age(id);
        recordAiUsage.mockClear();

        const swept = await repository.expireOverdueReservations();
        expect(swept.expired).toBeGreaterThanOrEqual(1);
        expect(await statusOf(id)).toEqual({
            status: "failed",
            failure_code: "dispatch_uncertain_expired",
        });
        // The attempt is metered once, at an estimate: about four bytes a token, and the
        // reserved maximum as its stated cost.
        expect(recordAiUsage).toHaveBeenCalledTimes(1);
        expect(recordAiUsage).toHaveBeenCalledWith(
            BigInt(companyId),
            actor.userId,
            expect.objectContaining({ inputTokens: 1000, outputTokens: 0, costUsd: 0.25 })
        );
        const [attempt] = await sql`SELECT settled_at, estimate_metered_at
            FROM pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE id=${attemptId}`;
        expect(attempt!.estimate_metered_at).not.toBeNull();
        // Left unsettled, so a late settlement from a process that is still alive lands.
        expect(attempt!.settled_at).toBeNull();
        // The failure record still reports the spend as unresolved, not as known.
        const [run] =
            await sql`SELECT failure_record FROM pdr_ai_v2_vantage_weekly_review_runs WHERE id=${id}`;
        expect(run!.failure_record).toMatchObject({
            unresolvedSpend: { attempts: 1, knownMaximumUsd: 0.25 },
        });

        // A second sweep finds nothing new for this run and meters nothing twice.
        recordAiUsage.mockClear();
        await repository.expireOverdueReservations();
        expect(recordAiUsage).not.toHaveBeenCalledWith(
            BigInt(companyId),
            actor.userId,
            expect.anything()
        );

        // A late settlement journals the real outcome without metering a second time.
        await repository.completeProviderAttempt(
            actor,
            id,
            attemptId,
            {
                statusClass: "success",
                httpStatus: 200,
                usage: { inputTokens: 900, outputTokens: 300 },
            },
            { owner: "deployment", modelId: "fixture" }
        );
        expect(recordAiUsage).not.toHaveBeenCalled();
        const [settled] =
            await sql`SELECT settled_at FROM pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE id=${attemptId}`;
        expect(settled!.settled_at).not.toBeNull();
    });

    test("V8: activation refuses a pointer that was restored away and back", async () => {
        const repository = createWeeklyReviewRepository(database, authority);
        const week = nextWeek();
        // Two accepted reports for the week; A is active.
        const [reportA, reportB] = [randomUUID(), randomUUID()];
        for (const report of [reportA, reportB])
            await sql`INSERT INTO pdr_ai_v2_vantage_weekly_review_runs
                (id,company_id,owner_id,week_start,idempotency_key,input_hash,status,dependencies,accepted_at,ciphertext,key_version)
                VALUES (${report},${companyId},${actor.userId},${week},${"seed-" + report},'seed','accepted','[]'::jsonb,now(),'sealed',1)`;
        await sql`INSERT INTO pdr_ai_v2_vantage_weekly_review_active(company_id,owner_id,week_start,run_id)
            VALUES (${companyId},${actor.userId},${week},${reportA})`;

        const candidate = randomUUID();
        await repository.reserveTopic(
            actor,
            "gen-" + randomUUID(),
            candidate,
            manifest(week, reportA)
        );
        // Explored, with time left on its run deadline.
        await sql`UPDATE pdr_ai_v2_vantage_weekly_review_runs
            SET exploration_dispatched=true, exploration_deadline_at=now()+interval '150 seconds'
            WHERE id=${candidate}`;
        const accept = () =>
            repository.accept(actor, candidate, {
                report: {},
                evidence: {},
                expectedActiveId: reportA,
                deadlineAt: Date.now() + 60_000,
            });
        // Unchanged pointer: the compare passes and the run fails later, for being unjudged.
        await expect(accept()).rejects.toMatchObject({ code: "unjudged_candidate" });

        // While it generates, the owner restores B and then A again in another tab.
        await repository.restore(actor, reportB, { expectedActiveId: reportA, key: randomUUID() });
        await repository.restore(actor, reportA, { expectedActiveId: reportB, key: randomUUID() });
        await expect(repository.active(actor, week)).resolves.toBe(reportA);

        // Same pointer value, newer version: activation refuses.
        await expect(accept()).rejects.toMatchObject({ code: "active_review_changed" });
    });

    test("V8: reservation refuses a pointer that already moved from what the client saw", async () => {
        const repository = createWeeklyReviewRepository(database, authority);
        const week = nextWeek();
        const report = randomUUID();
        await sql`INSERT INTO pdr_ai_v2_vantage_weekly_review_runs
            (id,company_id,owner_id,week_start,idempotency_key,input_hash,status,dependencies,accepted_at,ciphertext,key_version)
            VALUES (${report},${companyId},${actor.userId},${week},${"seed-" + report},'seed','accepted','[]'::jsonb,now(),'sealed',1)`;
        await sql`INSERT INTO pdr_ai_v2_vantage_weekly_review_active(company_id,owner_id,week_start,run_id)
            VALUES (${companyId},${actor.userId},${week},${report})`;
        await expect(
            repository.reserveTopic(
                actor,
                "gen-" + randomUUID(),
                randomUUID(),
                manifest(week, null)
            )
        ).rejects.toMatchObject({ code: "active_review_changed" });
    });
});
