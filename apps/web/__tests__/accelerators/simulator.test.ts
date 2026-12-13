/**
 * The preview harness's `/api/accelerators/*` is what UI work on the tab is done
 * against: its Programs must stay valid catalogue records, scoring must give the
 * chosen Programs a current fit, and the tracker must keep its records apart.
 */
import { CatalogueProgramSchema, hashValue } from "@launchstack/pipelines/accelerators";
import { FitAssessmentV1Schema } from "@launchstack/pipelines/accelerators/fit";

import type {
    AcceleratorRunView,
    AcceleratorsHome,
    TrackerOpportunity,
    TrackerTask,
} from "~/app/employer/tools/accelerators/api";
import { resetAcceleratorsSim, simulateAccelerators } from "~/app/dev/accelerators/simulator";

let now = Date.now();

async function call<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
    const response = await simulateAccelerators(
        new URL(url, "http://accelerators.local"),
        init,
        now
    );
    if (!response) throw new Error(`not simulated: ${url}`);
    return { status: response.status, body: (await response.json()) as T };
}
const send = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });

beforeEach(() => {
    now = Date.now();
    resetAcceleratorsSim();
});

describe("preview data", () => {
    it("serves valid catalogue records, hashed as the real catalogue hashes them", async () => {
        const { body } = await call<AcceleratorsHome>("/api/accelerators");
        expect(body.programs.length).toBeGreaterThan(10);
        for (const view of body.programs) {
            expect(CatalogueProgramSchema.safeParse(view.program).success).toBe(true);
            // Re-parsed in this realm: hashValue accepts only plain objects of the caller's realm.
            expect(view.contentHash).toBe(hashValue(JSON.parse(JSON.stringify(view.program))));
            expect(body.details[view.program.id]).toBeDefined();
            if (view.fit) {
                const { rubricVersion, eligibility, dimensions } = view.fit;
                expect(
                    FitAssessmentV1Schema.safeParse({ rubricVersion, eligibility, dimensions })
                        .success
                ).toBe(true);
            }
        }
    });
});

describe("scoring", () => {
    it("gives the chosen Program a current fit once the run finishes", async () => {
        const { body: home } = await call<AcceleratorsHome>("/api/accelerators");
        const unscored = home.programs.find(view => !view.fit)!.program.id;
        const started = await call<{ run: AcceleratorRunView }>(
            "/api/accelerators/match",
            send("POST", { programIds: [unscored], rescore: false })
        );
        expect(started.body.run.status).toBe("running");

        now += 5_000;
        const { body } = await call<{ run: AcceleratorRunView }>(
            `/api/accelerators/runs/${started.body.run.id}`
        );
        expect(body.run.status).toBe("completed");
        const { body: program } = await call<{ program: { freshness: { status: string } } }>(
            `/api/accelerators/programs/${unscored}`
        );
        expect(program.program.freshness.status).toBe("current");
    });

    it("refuses a second run while one is live", async () => {
        const { body: home } = await call<AcceleratorsHome>("/api/accelerators");
        const ids = home.programs.filter(view => !view.fit).map(view => view.program.id);
        await call("/api/accelerators/match", send("POST", { programIds: [ids[0]] }));
        const second = await call(
            "/api/accelerators/match",
            send("POST", { programIds: [ids[1]] })
        );
        expect(second.status).toBe(409);
    });

    it("scores one Program at a time and keeps finished scores after cancellation", async () => {
        const { body: home } = await call<AcceleratorsHome>("/api/accelerators");
        const ids = home.programs
            .filter(view => !view.fit)
            .slice(0, 2)
            .map(view => view.program.id)
            .sort();
        const started = await call<{ run: AcceleratorRunView }>(
            "/api/accelerators/match",
            send("POST", { programIds: [...ids].reverse() })
        );
        expect(started.body.run.programProgress.map(program => program.state)).toEqual([
            "scoring",
            "queued",
        ]);

        now += 3_000;
        const { body } = await call<{ run: AcceleratorRunView }>(
            `/api/accelerators/runs/${started.body.run.id}`
        );
        expect(body.run.progress).toEqual({ done: 1, total: 2 });
        expect(body.run.programProgress).toMatchObject([
            { programId: ids[0], state: "scored", score: expect.any(Number) },
            { programId: ids[1], state: "scoring", score: null },
        ]);

        await call(`/api/accelerators/runs/${started.body.run.id}/cancel`, { method: "POST" });
        now += 5_000;
        const stopped = await call<{ run: AcceleratorRunView }>(
            `/api/accelerators/runs/${started.body.run.id}`
        );
        expect(stopped.body.run.status).toBe("cancelled");
        expect(stopped.body.run.programProgress).toMatchObject([
            { programId: ids[0], state: "scored", score: expect.any(Number) },
            { programId: ids[1], state: "failed", score: null },
        ]);
    });
});

describe("tracker", () => {
    it("gives a newly tracked Program its own record, leaving the seeded ones intact", async () => {
        const { body: before } = await call<{ opportunities: TrackerOpportunity[] }>(
            "/api/accelerators/tracker"
        );
        const { body } = await call<{ opportunity: TrackerOpportunity }>(
            "/api/accelerators/tracker",
            send("POST", { programId: "techstars" })
        );
        expect(before.opportunities.map(entry => entry.id)).not.toContain(body.opportunity.id);

        await call(
            `/api/accelerators/tracker/${body.opportunity.id}`,
            send("PATCH", { status: "applied" })
        );
        const { body: after } = await call<{ opportunities: TrackerOpportunity[] }>(
            "/api/accelerators/tracker"
        );
        expect(after.opportunities).toHaveLength(before.opportunities.length + 1);
        expect(after.opportunities.find(entry => entry.programId === "y-combinator")?.status).toBe(
            "preparing"
        );
    });

    it("gives a new task an id no seeded task has", async () => {
        const { body: list } = await call<{ opportunities: TrackerOpportunity[] }>(
            "/api/accelerators/tracker"
        );
        const seeded = list.opportunities.find(entry => entry.tasks.length > 0)!;
        const { body } = await call<{ task: TrackerTask }>(
            `/api/accelerators/tracker/${seeded.id}/tasks`,
            send("POST", { title: "Ask a past founder for feedback" })
        );
        expect(seeded.tasks.map(task => task.id)).not.toContain(body.task.id);
    });

    it("snapshots a chosen cycle's deadline", async () => {
        const { body: list } = await call<{ opportunities: TrackerOpportunity[] }>(
            "/api/accelerators/tracker"
        );
        const tracked = list.opportunities.find(entry => entry.programId === "a16z-speedrun")!;
        const { body: home } = await call<AcceleratorsHome>("/api/accelerators");
        const cycle = home.programs
            .find(view => view.program.id === "a16z-speedrun")!
            .program.cycles.find(entry => entry.deadlineAt)!;
        const { body } = await call<{ opportunity: TrackerOpportunity }>(
            `/api/accelerators/tracker/${tracked.id}`,
            send("PATCH", { cycleId: cycle.id })
        );
        expect(body.opportunity.plannedDeadline).toBe(cycle.deadlineAt);
        expect(body.opportunity.plannedDeadlineOn).toBeNull();
    });
});
