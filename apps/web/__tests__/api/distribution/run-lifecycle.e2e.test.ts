/**
 * A run's lifecycle end to end, over fixture providers and a real database:
 * it works from the input frozen when it was created (the segment as it was,
 * and the answers given first), keeps its own results, reruns from that input
 * without planning or researching again, stops when it is stopped and stays
 * stopped, and a run that died is ended rather than left "queued" forever.
 */
import { and, count, eq } from "drizzle-orm";

import { company } from "@launchstack/store/schema";
import { configureDatabase } from "@launchstack/store/client";
import {
    createFixturePorts,
    enrichCandidate,
    failRun,
    prepareRun,
    programForRun,
    runDistributionPipeline,
    type DistributionPorts,
    type PlanInput,
} from "@launchstack/pipelines/distribution";
import {
    createProgram,
    createRun,
    failStaleRuns,
    getRun,
    listPartners,
    listRunResults,
    stopRun,
    touchRun,
    updateProgram,
    updateRun,
} from "@launchstack/pipelines/distribution/db";
import { distributionRuns, partnerEvidence } from "@launchstack/pipelines/distribution/schema";
import {
    snapshotProgram,
    type ProgramRecord,
    type RunInput,
} from "@launchstack/pipelines/distribution/types";

import { createFounderWeeklyReviewTestDatabase } from "../../founderWeeklyReview/testDb";

const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

describeDb("a Prospects run's lifecycle (fixture providers, real database)", () => {
    let testDb: Awaited<ReturnType<typeof createFounderWeeklyReviewTestDatabase>>;
    let companyId: bigint;
    let program: ProgramRecord;
    let input: RunInput;

    /** Fixture ports that remember every plan they were asked for. */
    const portsWithPlanLog = () => {
        const plans: PlanInput[] = [];
        const ports: DistributionPorts = createFixturePorts({ category: "specialty coffee" });
        const plan = ports.plan!;
        ports.plan = async planInput => {
            plans.push(planInput);
            return plan(planInput);
        };
        return { ports, plans };
    };

    const evidenceOf = async (runId: string) => {
        const [row] = await testDb.db
            .select({ n: count() })
            .from(partnerEvidence)
            .where(and(eq(partnerEvidence.companyId, companyId), eq(partnerEvidence.runId, runId)));
        return Number(row?.n ?? 0);
    };

    /** When each company's research last actually ran, by relationship. */
    const researchedAt = async () =>
        new Map(
            (await listPartners(companyId, { programId: program.id })).map(p => [
                p.relationship.id,
                p.relationship.researchedAt?.getTime() ?? null,
            ])
        );

    const newRun = (options: { freshResearch?: boolean } = {}, extra = {}) =>
        createRun({
            companyId,
            programId: program.id,
            userId: "user-1",
            options: { maxCandidates: 4, mode: "fixture", ...options },
            input,
            ...extra,
        });

    beforeAll(async () => {
        testDb = await createFounderWeeklyReviewTestDatabase();
        configureDatabase(testDb.db);
        const [row] = await testDb.db
            .insert(company)
            .values({ name: "Kōhī Roasters", numberOfEmployees: "8" })
            .returning();
        companyId = BigInt(row!.id);
        program = await createProgram({
            companyId,
            userId: "user-1",
            input: {
                name: "DACH coffee",
                offering: "Single-origin roasted specialty coffee",
                categories: ["specialty coffee"],
                hsCodes: ["0901"],
                targetTerritories: [{ country: "DE" }, { country: "NL" }],
                partnerKinds: ["importer", "distributor"],
                intent: "partners",
                constraints: null,
                knownPartnerDomains: [],
                customerDomains: [],
            },
        });
        input = {
            program: snapshotProgram(program),
            clarifications: [{ question: "Importers only?", answer: "Importers and distributors" }],
        };
    }, 120_000);

    afterAll(async () => {
        await testDb?.close();
    });

    it("works from the frozen input, keeps its own results, and reruns without planning or researching again", async () => {
        const first = await newRun();
        // Edited after the run was created: the run must not see it.
        await updateProgram(program.id, companyId, {
            offering: "Garden furniture",
            targetTerritories: [{ country: "FR" }],
        });
        const frozen = await programForRun({ runId: first.id, companyId, programId: program.id });
        expect(frozen.program.offering).toBe("Single-origin roasted specialty coffee");
        expect(frozen.program.clarifications).toEqual(input.clarifications);

        const one = portsWithPlanLog();
        const summary = await runDistributionPipeline(
            { runId: first.id, companyId, programId: program.id },
            one.ports
        );
        expect((await getRun(first.id, companyId))!.status).toBe("completed");
        expect(one.plans).toHaveLength(1);
        expect(one.plans[0]!.program.offering).toBe("Single-origin roasted specialty coffee");
        expect(one.plans[0]!.territories.map(t => t.country)).toEqual(["DE", "NL"]);
        expect(one.plans[0]!.program.clarifications).toEqual(input.clarifications);

        const firstResults = await listRunResults(first.id, companyId);
        expect(firstResults).toHaveLength(summary.shortlisted);
        // Real scores, not placeholders: researched companies score above zero.
        expect(firstResults.some(r => (r.fitScore ?? 0) > 0)).toBe(true);
        expect(await evidenceOf(first.id)).toBeGreaterThan(0);
        const researchedFirst = await researchedAt();
        expect([...researchedFirst.values()].every(t => t !== null)).toBe(true);

        // A rerun: same input and plan. No planning; research a day old is reused.
        const done = (await getRun(first.id, companyId))!;
        const again = await newRun({}, { plan: done.plan });
        const two = portsWithPlanLog();
        await runDistributionPipeline(
            { runId: again.id, companyId, programId: program.id },
            two.ports
        );
        expect((await getRun(again.id, companyId))!.status).toBe("completed");
        expect(two.plans).toHaveLength(0);
        expect((await getRun(again.id, companyId))!.plan).toEqual(done.plan);
        expect(await evidenceOf(again.id)).toBe(0);
        // Reuse did not restart the reuse clock: it would never expire otherwise.
        expect(await researchedAt()).toEqual(researchedFirst);
        const againResults = await listRunResults(again.id, companyId);
        expect(againResults.map(r => r.orgId).sort()).toEqual(
            firstResults.map(r => r.orgId).sort()
        );
        // The first run still reports what it found.
        expect(await listRunResults(first.id, companyId)).toHaveLength(firstResults.length);

        // Asking for fresh research reads the sites again.
        const fresh = await newRun({ freshResearch: true }, { plan: done.plan });
        await runDistributionPipeline(
            { runId: fresh.id, companyId, programId: program.id },
            portsWithPlanLog().ports
        );
        // Research ran again: every company's research time moved on. (Its
        // evidence is the same facts from the same pages, stored once.)
        const researchedFresh = await researchedAt();
        for (const [id, at] of researchedFirst)
            expect(researchedFresh.get(id)!).toBeGreaterThan(at!);
    }, 120_000);

    it("stops where it was stopped, keeps what it did, and stays stopped", async () => {
        const run = await newRun({ freshResearch: true });
        const controller = new AbortController();
        const ports: DistributionPorts = createFixturePorts({ category: "specialty coffee" });
        let researched = 0;
        // The first company finished: the person presses Stop.
        ports.publishDossier = async () => {
            researched += 1;
            if (researched === 1) {
                await stopRun(run.id, companyId);
                controller.abort();
            }
            return { documentId: 1 };
        };
        await runDistributionPipeline(
            { runId: run.id, companyId, programId: program.id, signal: controller.signal },
            ports
        );

        const stopped = (await getRun(run.id, companyId))!;
        expect(stopped.status).toBe("stopped");
        expect(stopped.completedAt).not.toBeNull();
        expect(stopped.summary).not.toBeNull();
        expect(researched).toBe(1);
        expect(await listRunResults(run.id, companyId)).toHaveLength(1);

        // Nothing after the stop changes its status or says it failed, and
        // stopping again is a no-op.
        await updateRun(run.id, companyId, { status: "completed" });
        await failRun({ runId: run.id, companyId }, "a late step threw");
        const after = (await getRun(run.id, companyId))!;
        expect(after.status).toBe("stopped");
        expect(after.errorMessage).toBeNull();
        expect(await stopRun(run.id, companyId)).toBeNull();
    }, 120_000);

    it("does nothing more once stopped, even when the job keeps running (a lost cancel)", async () => {
        const run = await newRun({ freshResearch: true });
        const ports: DistributionPorts = createFixturePorts({ category: "specialty coffee" });
        const ctx = { runId: run.id, companyId, programId: program.id };
        const prepared = await prepareRun(ctx, ports);
        expect(prepared.candidateRelationshipIds.length).toBeGreaterThan(0);

        // Stopped between steps; no signal reaches the job.
        await stopRun(run.id, companyId);
        for (const relationshipId of prepared.candidateRelationshipIds) {
            const result = await enrichCandidate(ctx, ports, {
                relationshipId,
                profile: prepared.profile,
            });
            expect(result.status).toBe("skipped");
        }
        expect(await listRunResults(run.id, companyId)).toHaveLength(0);
        expect(await evidenceOf(run.id)).toBe(0);
    }, 120_000);

    it("records nothing for a company stopped in the middle of its research", async () => {
        const run = await newRun({ freshResearch: true });
        const ports: DistributionPorts = createFixturePorts({ category: "specialty coffee" });
        const controller = new AbortController();
        const ctx = { runId: run.id, companyId, programId: program.id, signal: controller.signal };
        const prepared = await prepareRun(ctx, ports);
        const fetchPage = ports.fetchPage;
        // The first page research reads: the person presses Stop.
        ports.fetchPage = async (url, signal) => {
            if (!controller.signal.aborted) {
                await stopRun(run.id, companyId);
                controller.abort();
            }
            return fetchPage(url, signal);
        };
        const result = await enrichCandidate(ctx, ports, {
            relationshipId: prepared.candidateRelationshipIds[0]!,
            profile: prepared.profile,
        });
        expect(result.status).toBe("skipped");
        expect(await listRunResults(run.id, companyId)).toHaveLength(0);
        expect((await getRun(run.id, companyId))!.status).toBe("stopped");
    }, 120_000);

    it("does nothing at all for a run stopped before it was picked up", async () => {
        const run = await newRun();
        await stopRun(run.id, companyId);
        const plans = portsWithPlanLog();
        await runDistributionPipeline(
            { runId: run.id, companyId, programId: program.id },
            plans.ports
        );
        const after = (await getRun(run.id, companyId))!;
        expect(after.status).toBe("stopped");
        expect(after.summary).toBeNull();
        expect(plans.plans).toHaveLength(0);
    }, 120_000);

    it("keeps a company's earlier research when new research fails, and marks the run alive while it works", async () => {
        const run = await newRun({ freshResearch: true });
        const ports: DistributionPorts = createFixturePorts({ category: "specialty coffee" });
        const ctx = { runId: run.id, companyId, programId: program.id };
        const prepared = await prepareRun(ctx, ports);
        const relationshipId = prepared.candidateRelationshipIds[0]!;
        const before = (await listPartners(companyId, { programId: program.id })).find(
            p => p.relationship.id === relationshipId
        )!;
        expect(before.relationship.dossier).not.toBeNull();

        const longAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
        await testDb.db
            .update(distributionRuns)
            .set({ updatedAt: longAgo })
            .where(eq(distributionRuns.id, run.id));
        ports.fetchPage = async () => {
            throw new Error("site went away");
        };
        await enrichCandidate(ctx, ports, { relationshipId, profile: prepared.profile });

        const after = (await listPartners(companyId, { programId: program.id })).find(
            p => p.relationship.id === relationshipId
        )!;
        expect(after.relationship.dossier).toEqual(before.relationship.dossier);
        // Not counted as new research: the reuse clock did not move.
        expect(after.relationship.researchedAt).toEqual(before.relationship.researchedAt);
        // Working on a company bumped the run row.
        const [row] = await testDb.db
            .select({ updatedAt: distributionRuns.updatedAt })
            .from(distributionRuns)
            .where(eq(distributionRuns.id, run.id));
        expect(row!.updatedAt!.getTime()).toBeGreaterThan(longAgo.getTime());
    }, 120_000);

    it("ends a run nobody picked up, and leaves a fresh one alone", async () => {
        const forgotten = await newRun();
        const fresh = await newRun();
        await testDb.db
            .update(distributionRuns)
            .set({ createdAt: new Date(Date.now() - 60 * 60 * 1000) })
            .where(eq(distributionRuns.id, forgotten.id));

        expect(await failStaleRuns(companyId)).toBe(1);
        const ended = (await getRun(forgotten.id, companyId))!;
        expect(ended.status).toBe("failed");
        expect(ended.errorMessage).toMatch(/never started/i);
        expect((await getRun(fresh.id, companyId))!.status).toBe("queued");
        // An ended run stays ended, whatever a late step writes.
        await updateRun(forgotten.id, companyId, { status: "completed" });
        expect((await getRun(forgotten.id, companyId))!.status).toBe("failed");
    });

    it("ends a run that went silent, but not one still researching", async () => {
        const silent = await newRun();
        const busy = await newRun();
        const longAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
        for (const run of [silent, busy])
            await testDb.db
                .update(distributionRuns)
                .set({ status: "enriching", startedAt: longAgo, updatedAt: longAgo })
                .where(eq(distributionRuns.id, run.id));
        // Researching a company bumps the row, however long the run has gone.
        await touchRun(busy.id, companyId);

        expect(await failStaleRuns(companyId)).toBe(1);
        const ended = (await getRun(silent.id, companyId))!;
        expect(ended.status).toBe("failed");
        expect(ended.errorMessage).toMatch(/stopped responding/i);
        expect((await getRun(busy.id, companyId))!.status).toBe("enriching");
    });
});
