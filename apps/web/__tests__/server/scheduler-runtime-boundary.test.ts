/**
 * Who may reach the whole scheduler (ADR-017).
 *
 * `~/server/scheduler` gives feature code `jobs` and `runs`. The passes, the
 * executor and the operator's reads across workspaces live in
 * `~/server/scheduler/runtime`, and only the files listed here may import it.
 * A subapp that needs something the narrow face lacks should have it added
 * there, on purpose, not reach round it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { schedulerClient, type Scheduler } from "@launchstack/scheduler";

const WEB_SRC = path.resolve(__dirname, "../../src");
const RUNTIME_MODULE = path.join(WEB_SRC, "server/scheduler/runtime");

/** Files in apps/web/src that may import the runtime, relative to src. */
const ALLOWED = [
    // The Inngest functions step through the executor.
    "server/inngest/functions/schedulerRun.ts",
    // Hands subapps the narrow face.
    "server/scheduler/index.ts",
];

function sourceFiles(dir: string): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(dir)) {
        if (entry === "node_modules" || entry.startsWith(".")) continue;
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) found.push(...sourceFiles(full));
        else if (/\.(ts|tsx|mts|cts)$/.test(entry)) found.push(full);
    }
    return found;
}

/** Every module a file names: `from "x"`, `import("x")`, `require("x")`, `jest.mock("x")`. */
function specifiersOf(text: string): string[] {
    const pattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g;
    return [...text.matchAll(pattern)].map(match => match[1]!);
}

/** Whether `specifier`, written in `file`, is the scheduler's runtime module. */
function namesRuntime(file: string, specifier: string): boolean {
    const bare = specifier.replace(/\.(ts|js)$/, "");
    if (bare === "~/server/scheduler/runtime") return true;
    if (!bare.startsWith(".")) return false;
    return path.resolve(path.dirname(file), bare) === RUNTIME_MODULE;
}

describe("the scheduler runtime boundary", () => {
    it("is imported only by the scheduler's own entry point and its Inngest functions", () => {
        const files = sourceFiles(WEB_SRC);
        // The scan is only worth something if it reads the tree it guards.
        expect(files.length).toBeGreaterThan(500);
        const importers = files
            .filter(file =>
                specifiersOf(readFileSync(file, "utf8")).some(specifier =>
                    namesRuntime(file, specifier)
                )
            )
            .map(file => path.relative(WEB_SRC, file))
            .sort();
        expect(importers).toEqual(ALLOWED);
    });

    it("recognises the module however it is named", () => {
        const inScheduler = path.join(WEB_SRC, "server/scheduler/index.ts");
        const inFeature = path.join(WEB_SRC, "app/api/example/route.ts");
        expect(namesRuntime(inFeature, "~/server/scheduler/runtime")).toBe(true);
        expect(namesRuntime(inScheduler, "./runtime")).toBe(true);
        expect(namesRuntime(inFeature, "../../../server/scheduler/runtime")).toBe(true);
        expect(namesRuntime(inFeature, "../../../server/scheduler/runtime.ts")).toBe(true);
        // The narrow face, and other modules that happen to be called runtime.
        expect(namesRuntime(inFeature, "~/server/scheduler")).toBe(false);
        expect(namesRuntime(inFeature, "./runtime")).toBe(false);
        expect(namesRuntime(inFeature, "@launchstack/runtime")).toBe(false);
        expect(
            specifiersOf(
                'import { a } from "~/x";\nconst b = await import("./y");\nconst c = require("z");'
            )
        ).toEqual(["~/x", "./y", "z"]);
    });

    it("the face subapps get has jobs and runs, and no way to the rest", () => {
        const jobs = { create: jest.fn() };
        const runs = { get: jest.fn() };
        const whole = {
            jobs,
            runs,
            executor: { claim: jest.fn() },
            admin: { listJobs: jest.fn() },
            tick: jest.fn(),
            drain: jest.fn(),
            reconcile: jest.fn(),
            backlog: jest.fn(),
            registry: {},
            config: {},
        } as unknown as Scheduler;
        const face = schedulerClient(whole);
        expect(Object.keys(face).sort()).toEqual(["jobs", "runs"]);
        expect(face.jobs).toBe(jobs);
        expect(face.runs).toBe(runs);
        expect(Object.isFrozen(face)).toBe(true);
        for (const hidden of ["executor", "admin", "tick", "drain", "reconcile", "backlog"]) {
            expect(hidden in face).toBe(false);
        }
    });
});
