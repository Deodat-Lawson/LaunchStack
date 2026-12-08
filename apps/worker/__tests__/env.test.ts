import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { parseWorkerEnv, resolveChatModelsConfig } from "../src/env";

describe("parseWorkerEnv", () => {
    it("applies defaults with an empty environment", () => {
        const env = parseWorkerEnv({} as NodeJS.ProcessEnv);
        expect(env.WORKER_PORT).toBe(8020);
        expect(env.OUTBOX_BATCH_SIZE).toBe(10);
        expect(env.OUTBOX_IDLE_POLL_MS).toBe(2000);
        // 60 min: must stay above the slowest expected handler (long archive
        // expansions) — a premature reclaim double-runs work.
        expect(env.OUTBOX_STALE_CLAIM_MS).toBe(60 * 60_000);
        expect(env.LOG_LEVEL).toBe("info");
    });

    it("runs the scheduler loop unless it is switched off", () => {
        const defaults = parseWorkerEnv({} as NodeJS.ProcessEnv);
        expect(defaults.SCHEDULER_ENABLED).toBe(true);
        expect(defaults.SCHEDULER_TICK_MS).toBe(5000);
        expect(defaults.SCHEDULER_RECONCILE_INTERVAL_MS).toBe(60_000);

        for (const off of ["false", "0", "off", "no", "FALSE", " Off "]) {
            expect(
                parseWorkerEnv({ SCHEDULER_ENABLED: off } as NodeJS.ProcessEnv).SCHEDULER_ENABLED
            ).toBe(false);
        }
        for (const on of ["true", "1", "yes", "on", "", " TRUE "]) {
            expect(
                parseWorkerEnv({ SCHEDULER_ENABLED: on } as NodeJS.ProcessEnv).SCHEDULER_ENABLED
            ).toBe(true);
        }
        // Neither a yes nor a no is refused at startup. A mistyped "false"
        // must not leave the loops running, and a mistyped "true" must not
        // stop every schedule, so the worker says so instead of guessing.
        for (const unclear of ["flase", "disabled", "2", "nope"]) {
            expect(() =>
                parseWorkerEnv({ SCHEDULER_ENABLED: unclear } as NodeJS.ProcessEnv)
            ).toThrow(/SCHEDULER_ENABLED: must be true\/1\/on\/yes or false\/0\/off\/no/);
        }
    });

    it("keeps the scheduler's intervals within sane bounds", () => {
        expect(
            parseWorkerEnv({ SCHEDULER_TICK_MS: "1000" } as NodeJS.ProcessEnv).SCHEDULER_TICK_MS
        ).toBe(1000);
        expect(() => parseWorkerEnv({ SCHEDULER_TICK_MS: "10" } as NodeJS.ProcessEnv)).toThrow(
            /SCHEDULER_TICK_MS/
        );
        // No longer than the shortest interval a job may have.
        expect(
            parseWorkerEnv({ SCHEDULER_TICK_MS: "60000" } as NodeJS.ProcessEnv).SCHEDULER_TICK_MS
        ).toBe(60_000);
        expect(() => parseWorkerEnv({ SCHEDULER_TICK_MS: "60001" } as NodeJS.ProcessEnv)).toThrow(
            /SCHEDULER_TICK_MS/
        );
        expect(() =>
            parseWorkerEnv({ SCHEDULER_RECONCILE_INTERVAL_MS: "100" } as NodeJS.ProcessEnv)
        ).toThrow(/SCHEDULER_RECONCILE_INTERVAL_MS/);
    });

    it("coerces numeric strings", () => {
        const env = parseWorkerEnv({
            WORKER_PORT: "9000",
            OUTBOX_BATCH_SIZE: "25",
        } as NodeJS.ProcessEnv);
        expect(env.WORKER_PORT).toBe(9000);
        expect(env.OUTBOX_BATCH_SIZE).toBe(25);
    });

    it("rejects invalid values with every offending field named", () => {
        expect(() =>
            parseWorkerEnv({
                WORKER_PORT: "not-a-port",
                OUTBOX_BATCH_SIZE: "0",
                LOG_LEVEL: "verbose",
            } as NodeJS.ProcessEnv)
        ).toThrow(/WORKER_PORT[\s\S]*OUTBOX_BATCH_SIZE[\s\S]*LOG_LEVEL/);
    });

    it("takes every log level the web app takes, since a checkout gives both the same .env", () => {
        // The worker's logger has four levels: the two it lacks map to the nearest.
        const level = (value: string) =>
            parseWorkerEnv({ LOG_LEVEL: value } as NodeJS.ProcessEnv).LOG_LEVEL;
        expect(["fatal", "error", "warn", "info", "debug", "trace"].map(level)).toEqual([
            "error",
            "error",
            "warn",
            "info",
            "debug",
            "debug",
        ]);
    });

    it("enforces the stale-claim floor (reclaiming live claims is destructive)", () => {
        expect(() =>
            parseWorkerEnv({ OUTBOX_STALE_CLAIM_MS: "1000" } as NodeJS.ProcessEnv)
        ).toThrow(/OUTBOX_STALE_CLAIM_MS/);
    });
});

describe("resolveChatModelsConfig", () => {
    const workerDir = resolve("/app/apps/worker");
    const cwd = workerDir;
    const shared = resolve("/app/apps/web/config/chat-models.yaml");

    it("defaults to the shared web config when unset and the file exists", () => {
        const result = resolveChatModelsConfig({
            configured: undefined,
            workerDir,
            cwd,
            exists: p => p === shared,
        });
        expect(result).toEqual({ value: shared, reason: "defaulted" });
    });

    it("leaves env alone when unset and the shared file is missing", () => {
        const result = resolveChatModelsConfig({
            configured: undefined,
            workerDir,
            cwd,
            exists: () => false,
        });
        expect(result).toBeUndefined();
    });

    it("remaps a relative path missing from cwd to the shared web location", () => {
        // The compose shared-env default: relative, resolves fine from apps/web
        // but not from the worker's WORKDIR — must not crash-loop the worker.
        const result = resolveChatModelsConfig({
            configured: "config/chat-models.yaml",
            workerDir,
            cwd,
            exists: p => p === shared,
        });
        expect(result).toEqual({ value: shared, reason: "remapped-to-web" });
    });

    it("respects a relative path that exists from the worker cwd", () => {
        const result = resolveChatModelsConfig({
            configured: "config/chat-models.yaml",
            workerDir,
            cwd,
            exists: p => p === resolve(workerDir, "config/chat-models.yaml"),
        });
        expect(result).toBeUndefined();
    });

    it("never rewrites an absolute path, even a broken one", () => {
        const result = resolveChatModelsConfig({
            configured: resolve("/etc/launchstack/chat-models.yaml"),
            workerDir,
            cwd,
            exists: () => false,
        });
        expect(result).toBeUndefined();
    });

    it("leaves a relative path alone when no candidate exists (engine reports the real error)", () => {
        const result = resolveChatModelsConfig({
            configured: "nope/chat-models.yaml",
            workerDir,
            cwd,
            exists: () => false,
        });
        expect(result).toBeUndefined();
    });
});
