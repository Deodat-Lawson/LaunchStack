/**
 * In-memory `/api/accelerators/*` for the preview harness: fourteen real public
 * Programs (from fixtures/accelerators) with their sourced details, invented fit
 * results for some of them, a tracker with two saved Programs, three well-known
 * public YC companies for Y Combinator's Similar companies tab, and scoring runs
 * that finish a few seconds after they start and give the chosen Programs a fit.
 */
import type {
    AcceleratorRunView,
    AcceleratorsHome,
    PastCompany,
    ProgramView,
    SimilarCompaniesView,
    TrackerOpportunity,
    TrackerTask,
} from "~/app/employer/tools/accelerators/api";
import type { ProgramDetailsMap } from "~/app/employer/tools/accelerators/_lib/details";

import previewData from "./preview-data.json";

const DATA = previewData as unknown as { programs: ProgramView[]; details: ProgramDetailsMap };
const RUN_MS = 4_000;
const PRICE = 167;

interface World {
    programs: ProgramView[];
    tracker: TrackerOpportunity[];
    runs: Map<string, { view: AcceleratorRunView; programIds: string[]; finishAt: number }>;
    nextId: number;
}

function iso(at: number): string {
    return new Date(at).toISOString();
}

function seed(): World {
    const now = Date.now();
    const opportunity = (programId: string, index: number): TrackerOpportunity => {
        const createdAt = iso(now - (index + 2) * 86_400_000);
        const id = `preview-opportunity-${index + 1}`;
        return {
            id,
            programId,
            cycleId: null,
            priority: index === 0 ? "high" : "medium",
            status: index === 0 ? "preparing" : "shortlisted",
            notes: index === 0 ? "Preview data: ask the batch partner about the Spring batch." : "",
            submittedOn: null,
            nextAction: index === 0 ? "Finish the application video" : null,
            plannedDeadline: null,
            plannedDeadlineOn: null,
            createdAt,
            updatedAt: createdAt,
            tasks:
                index === 0
                    ? [
                          {
                              id: "preview-task-1",
                              opportunityId: id,
                              title: "Record the one-minute founder video",
                              dueOn: iso(now + 5 * 86_400_000).slice(0, 10),
                              priority: "high",
                              done: false,
                              completedAt: null,
                              createdAt,
                              updatedAt: createdAt,
                          },
                      ]
                    : [],
        };
    };
    return {
        programs: structuredClone(DATA.programs),
        tracker: ["y-combinator", "a16z-speedrun"].map(opportunity),
        runs: new Map(),
        // Above the seeded `preview-opportunity-1/2` and `preview-task-1`.
        nextId: 100,
    };
}

let world = seed();

export function resetAcceleratorsSim(): void {
    world = seed();
}

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const err = (status: number, error: string, code: string) => json({ error, code }, status);

async function readBody(init?: RequestInit): Promise<Record<string, unknown>> {
    if (!init?.body || typeof init.body !== "string") return {};
    try {
        const parsed: unknown = JSON.parse(init.body);
        return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

/** A finished run gives each chosen Program the first stored fit, marked current. */
function settleRuns(now: number): void {
    const template = DATA.programs.find(view => view.fit)?.fit ?? null;
    for (const run of world.runs.values()) {
        if (run.view.status !== "running" || now < run.finishAt) continue;
        for (const id of run.programIds) {
            const view = world.programs.find(entry => entry.program.id === id);
            if (!view || !template) continue;
            view.fit = structuredClone(template);
            view.freshness = { status: "current", reasons: [], assessedAt: iso(now) };
        }
        const scored = run.programIds.length;
        run.view = {
            ...run.view,
            status: "completed",
            steps: run.view.steps.map(step => ({ ...step, status: "done", completedAt: iso(now) })),
            summary: {
                headline: `Scored ${scored} Programs`,
                counts: { matched: scored, notAssessed: 0 },
            },
            creditsUsed: scored * PRICE,
            completedAt: iso(now),
        };
    }
}

function startRun(programIds: string[], rescore: boolean, now: number): Response {
    if ([...world.runs.values()].some(run => run.view.status === "running")) {
        return err(409, "A company run is already in progress", "run_in_progress");
    }
    const known = new Set(world.programs.map(view => view.program.id));
    const valid = [...new Set(programIds)].filter(id => known.has(id));
    if (!valid.length || valid.length !== programIds.length) {
        return err(400, "Choose Programs from the catalogue", "invalid_programs");
    }
    const ids = rescore
        ? valid
        : valid.filter(
              id =>
                  world.programs.find(view => view.program.id === id)?.freshness.status !==
                  "current"
          );
    if (!ids.length) {
        return err(409, "Every chosen Program already has a current result", "all_current");
    }
    const id = `preview-run-${world.nextId++}`;
    const view: AcceleratorRunView = {
        id,
        kind: "programs",
        status: "running",
        steps: [
            {
                id: "generate",
                label: "Score",
                status: "running",
                detail: null,
                startedAt: iso(now),
            },
            { id: "save", label: "Save", status: "waiting", detail: null },
        ],
        summary: null,
        error: null,
        creditsUsed: 0,
        createdAt: iso(now),
        startedAt: iso(now),
        completedAt: null,
    };
    world.runs.set(id, { view, programIds: ids, finishAt: now + RUN_MS });
    return json({ run: view });
}

/** Public YC directory entries, so the tab's "Real YC data" badge stays true in the preview. */
const SIMILAR: PastCompany[] = [
    ["airbnb", "Airbnb", "Winter 2009", "2009-01-01", "Book accommodations around the world."],
    ["stripe", "Stripe", "Summer 2009", "2009-06-01", "Economic infrastructure for the internet."],
    ["dropbox", "Dropbox", "Summer 2007", "2007-06-01", "Backup and share files in seconds."],
].map(([slug, name, batch, batchStartsOn, oneLiner]) => ({
    id: `y-combinator:${slug}`,
    programId: "y-combinator",
    slug: slug!,
    externalId: slug!,
    name: name!,
    formerNames: [],
    batch: batch!,
    batchStartsOn: batchStartsOn!,
    oneLiner: oneLiner!,
    description: null,
    industries: [],
    tags: [],
    location: "San Francisco, CA, USA",
    regions: ["America / Canada"],
    status: null,
    teamSize: null,
    website: null,
    profileUrl: `https://www.ycombinator.com/companies/${slug}`,
    sourceUrl: `https://www.ycombinator.com/companies/${slug}`,
}));

function similar(programId: string): SimilarCompaniesView {
    if (programId !== "y-combinator") return { supported: false };
    return {
        supported: true,
        profileReady: true,
        totalCompanies: SIMILAR.length,
        companies: SIMILAR.map(company => ({
            company,
            sharedTerms: ["small business", "operations"],
            application: null,
        })),
    };
}

export async function simulateAccelerators(
    url: URL,
    init: RequestInit | undefined,
    now: number
): Promise<Response | null> {
    if (!url.pathname.startsWith("/api/accelerators")) return null;
    settleRuns(now);
    const method = (init?.method ?? "GET").toUpperCase();
    const [head, id, third, taskId] = url.pathname
        .replace(/^\/api\/accelerators\/?/, "")
        .split("/")
        .filter(Boolean)
        .map(decodeURIComponent);

    if (!head && method === "GET") {
        const home: AcceleratorsHome = {
            programs: world.programs,
            profileReady: true,
            canEdit: true,
            costs: { matchPerProgram: PRICE },
            details: DATA.details,
        };
        return json(home);
    }

    if (head === "programs" && id && method === "GET") {
        const view = world.programs.find(entry => entry.program.id === id);
        if (!view) return err(404, "Program not found", "program_not_found");
        if (third === "similar") return json({ similar: similar(id) });
        return json({ program: view });
    }

    if (head === "match" && method === "POST") {
        const body = await readBody(init);
        const ids = Array.isArray(body.programIds)
            ? body.programIds.filter((value): value is string => typeof value === "string")
            : [];
        return startRun(ids, body.rescore === true, now);
    }

    if (head === "runs" && id && method === "GET") {
        const run = world.runs.get(id);
        return run ? json({ run: run.view }) : err(404, "Run not found", "run_not_found");
    }

    if (head === "tracker") {
        if (!id) {
            if (method === "GET") return json({ opportunities: world.tracker });
            if (method === "POST") {
                const body = await readBody(init);
                const programId = typeof body.programId === "string" ? body.programId : "";
                if (!world.programs.some(view => view.program.id === programId)) {
                    return err(404, "Program not found", "program_not_found");
                }
                const cycleId = typeof body.cycleId === "string" ? body.cycleId : null;
                const existing = world.tracker.find(
                    entry => entry.programId === programId && entry.cycleId === cycleId
                );
                if (existing) return json({ opportunity: existing });
                const stamp = iso(now);
                const created: TrackerOpportunity = {
                    id: `preview-opportunity-${world.nextId++}`,
                    programId,
                    cycleId,
                    priority: "medium",
                    status: "shortlisted",
                    notes: "",
                    submittedOn: null,
                    nextAction: null,
                    plannedDeadline: null,
                    plannedDeadlineOn: null,
                    createdAt: stamp,
                    updatedAt: stamp,
                    tasks: [],
                };
                world.tracker.push(created);
                return json({ opportunity: created });
            }
        }
        const opportunity = world.tracker.find(entry => entry.id === id);
        if (!opportunity) return err(404, "Opportunity not found", "opportunity_not_found");
        if (!third) {
            if (method === "GET") return json({ opportunity });
            if (method === "PATCH") {
                const patch = await readBody(init);
                // Choosing a cycle snapshots its official deadline, as the real tracker does.
                if (typeof patch.cycleId === "string" || patch.cycleId === null) {
                    const cycle = world.programs
                        .find(view => view.program.id === opportunity.programId)
                        ?.program.cycles.find(entry => entry.id === patch.cycleId);
                    patch.plannedDeadline = cycle?.deadlineAt ?? null;
                    patch.plannedDeadlineOn = cycle?.deadlineAt ? null : (cycle?.dateOnly ?? null);
                }
                Object.assign(opportunity, patch, { updatedAt: iso(now) });
                return json({ opportunity });
            }
            if (method === "DELETE") {
                world.tracker = world.tracker.filter(entry => entry !== opportunity);
                return json({ deleted: true });
            }
        }
        if (third === "tasks") {
            if (!taskId && method === "POST") {
                const body = await readBody(init);
                const stamp = iso(now);
                const done = body.done === true;
                const task: TrackerTask = {
                    id: `preview-task-${world.nextId++}`,
                    opportunityId: opportunity.id,
                    title: typeof body.title === "string" ? body.title : "Untitled task",
                    dueOn: typeof body.dueOn === "string" ? body.dueOn : null,
                    priority:
                        body.priority === "low" || body.priority === "high"
                            ? body.priority
                            : "medium",
                    done,
                    completedAt: done ? stamp : null,
                    createdAt: stamp,
                    updatedAt: stamp,
                };
                opportunity.tasks.push(task);
                return json({ task });
            }
            const task = opportunity.tasks.find(entry => entry.id === taskId);
            if (!task) return err(404, "Task not found", "task_not_found");
            if (method === "PATCH") {
                const body = await readBody(init);
                const wasDone = task.done;
                Object.assign(task, body, { updatedAt: iso(now) });
                if (task.done !== wasDone) task.completedAt = task.done ? iso(now) : null;
                return json({ task });
            }
            if (method === "DELETE") {
                opportunity.tasks = opportunity.tasks.filter(entry => entry !== task);
                return json({ deleted: true });
            }
        }
    }

    return err(404, "Not in the preview simulator", "not_found");
}
