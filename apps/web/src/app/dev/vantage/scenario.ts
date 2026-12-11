import { resetPlanningFixture } from "./planning-fixture";
import { resetSimulatorWorld } from "./simulator";
import { resetWeeklyReviewFixture } from "./weekly-review-fixture";

/**
 * What the preview opens on. `?state=` in the harness URL picks the week:
 * - `decide` (default): this week's brief, nothing decided yet;
 * - `plan`: every topic decided, a proposed plan with last week's unfinished task offered;
 * - `work`: the plan approved and under way, as the Work board draws it;
 * - `states`: every task status at once (queued, failed, blocked, stalled, cancelled…);
 * - `empty`: no brief this week, last week's in History;
 * - `setup`: no company context, no goals and no agents chosen, and no
 *   commitments, evidence or metrics (their empty states).
 *
 * `?fail=` switches on failures, comma separated: `settings`, `plan` and
 * `heartbeat` fail to load; `save` makes every change fail as temporarily
 * unavailable; `stale` makes plan changes conflict; `carryover` adds an
 * inaccessible carried-over task; `generate` stops a new brief at its check;
 * `agents` leaves the workspace with no active agents (every task is yours).
 */
export type PreviewState = "decide" | "plan" | "work" | "states" | "empty" | "setup";
export type PreviewFailure =
    | "settings"
    | "plan"
    | "heartbeat"
    | "save"
    | "stale"
    | "carryover"
    | "generate"
    | "agents";

const STATES: readonly PreviewState[] = ["decide", "plan", "work", "states", "empty", "setup"];
const FAILURES: readonly PreviewFailure[] = [
    "settings",
    "plan",
    "heartbeat",
    "save",
    "stale",
    "carryover",
    "generate",
    "agents",
];

export type PreviewScenario = { state: PreviewState; fail: PreviewFailure[] };

export function readScenario(search: string): PreviewScenario {
    const params = new URLSearchParams(search);
    const state = STATES.find(value => value === params.get("state")) ?? "decide";
    const fail = (params.get("fail") ?? "")
        .split(",")
        .map(value => value.trim())
        .filter((value): value is PreviewFailure => FAILURES.some(known => known === value));
    return { state, fail };
}

/** Resets both fixtures to one scenario. */
export function seedPreview({ state, fail }: PreviewScenario) {
    const weeks = resetWeeklyReviewFixture(state, fail);
    resetPlanningFixture({ state, fail, ...weeks });
    resetSimulatorWorld(state === "setup");
}
