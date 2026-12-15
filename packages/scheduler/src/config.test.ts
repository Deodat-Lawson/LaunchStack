import { describe, expect, it } from "vitest";

import {
    DEFAULT_SCHEDULER_CONFIG,
    dispatchBackoffMs,
    minMisfireGraceForTick,
    resolveSchedulerConfig,
} from "./config";

describe("resolveSchedulerConfig", () => {
    it("is the defaults when nothing is overridden", () => {
        expect(resolveSchedulerConfig()).toEqual(DEFAULT_SCHEDULER_CONFIG);
    });

    it("overrides one setting or one limit and leaves the rest", () => {
        const config = resolveSchedulerConfig({
            tickBatchSize: 3,
            limits: { maxChildren: 2 },
        });
        expect(config.tickBatchSize).toBe(3);
        expect(config.limits.maxChildren).toBe(2);
        expect(config.dispatchBatchSize).toBe(DEFAULT_SCHEDULER_CONFIG.dispatchBatchSize);
        expect(config.limits.maxJobsPerCompany).toBe(
            DEFAULT_SCHEDULER_CONFIG.limits.maxJobsPerCompany
        );
        // The defaults themselves are not written to.
        expect(DEFAULT_SCHEDULER_CONFIG.tickBatchSize).toBe(25);
        expect(DEFAULT_SCHEDULER_CONFIG.limits.maxChildren).toBe(12);
    });
});

describe("minMisfireGraceForTick", () => {
    it("is three tick intervals, and never less than the service's own default", () => {
        // The default loop looks every five seconds: the default floor stands.
        expect(minMisfireGraceForTick(5000)).toBe(15_000);
        expect(minMisfireGraceForTick(250)).toBe(15_000);
        // A loop that looks once a minute finds every slot up to a minute late.
        expect(minMisfireGraceForTick(60_000)).toBe(180_000);
        expect(minMisfireGraceForTick(300_000)).toBe(900_000);
    });
});

describe("dispatchBackoffMs", () => {
    it("doubles from the base and stops at the longest wait", () => {
        const config = resolveSchedulerConfig({
            dispatchBackoffBaseMs: 1000,
            dispatchBackoffMaxMs: 10_000,
        });
        expect([1, 2, 3, 4, 5, 6, 60].map(attempts => dispatchBackoffMs(attempts, config))).toEqual(
            [1000, 2000, 4000, 8000, 10_000, 10_000, 10_000]
        );
        // An attempt count below one is treated as the first.
        expect(dispatchBackoffMs(0, config)).toBe(1000);
    });
});
