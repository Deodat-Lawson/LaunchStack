/**
 * The service's tunables, with the defaults a deployment gets when it sets
 * nothing. The host passes overrides to `createScheduler`; nothing here
 * reads the environment.
 */
export interface SchedulerLimits {
    /** Children one run may delegate to. */
    maxChildren: number;
    /** Serialized size of a job's or a child's input. */
    maxInputBytes: number;
    /** Serialized size of a run's or a child's result. */
    maxResultBytes: number;
    /** Jobs a workspace may have that can still fire: active or paused ones. */
    maxJobsPerCompany: number;
    minIntervalSeconds: number;
    maxIntervalSeconds: number;
    maxRunTimeoutSeconds: number;
    maxChildTimeoutSeconds: number;
    maxMisfireGraceSeconds: number;
}

export interface SchedulerConfig {
    /** Due jobs handled per tick. */
    tickBatchSize: number;
    /**
     * A job the tick could not process (its transaction failed) is left out of
     * this process's next passes for base, 2×base, 4×base … up to max, so one
     * bad row is neither hammered nor allowed to hold up the jobs behind it.
     */
    tickRetryBaseMs: number;
    tickRetryMaxMs: number;
    /**
     * The least grace any slot gets before it counts as missed, whatever the
     * job asks for. It has to exceed the gap between two passes of the loop:
     * a tighter grace would call every slot missed. The host that runs the
     * loop sets it from its tick interval.
     */
    minMisfireGraceMs: number;
    /** Dispatches claimed per drain. */
    dispatchBatchSize: number;
    /**
     * How long a claimed dispatch stays invisible to other dispatchers. A
     * dispatcher that dies mid-send leaves the row due again after this.
     */
    dispatchClaimMs: number;
    /** How long one send may take before it counts as failed (and is retried). */
    dispatchPublishTimeoutMs: number;
    /** A failed send waits base, 2×base, 4×base … up to max. */
    dispatchBackoffBaseMs: number;
    dispatchBackoffMaxMs: number;
    /**
     * A run still queued this long after its dispatch was sent is sent again
     * under a new event id: the first event never reached a worker.
     */
    redispatchAfterMs: number;
    maxRedispatches: number;
    /** A run still queued this long after it was created fails as never started. */
    queuedExpiryMs: number;
    /**
     * Past its deadline a run gets this long to write its result before the
     * reconciler marks it timed out. It covers the last agent phase.
     */
    finishAllowanceMs: number;
    /**
     * How often a phase that is under way looks whether its run was called
     * off. A cancelled run stops spending model calls within this long.
     */
    cancelCheckMs: number;
    limits: SchedulerLimits;
}

export const DEFAULT_SCHEDULER_CONFIG: SchedulerConfig = {
    tickBatchSize: 25,
    tickRetryBaseMs: 5_000,
    tickRetryMaxMs: 5 * 60_000,
    minMisfireGraceMs: 15_000,
    dispatchBatchSize: 50,
    dispatchClaimMs: 60_000,
    dispatchPublishTimeoutMs: 15_000,
    dispatchBackoffBaseMs: 5_000,
    dispatchBackoffMaxMs: 5 * 60_000,
    redispatchAfterMs: 10 * 60_000,
    maxRedispatches: 5,
    queuedExpiryMs: 24 * 3_600_000,
    finishAllowanceMs: 15 * 60_000,
    cancelCheckMs: 5_000,
    limits: {
        maxChildren: 12,
        maxInputBytes: 64 * 1024,
        maxResultBytes: 512 * 1024,
        maxJobsPerCompany: 1000,
        minIntervalSeconds: 60,
        maxIntervalSeconds: 366 * 86_400,
        maxRunTimeoutSeconds: 6 * 3600,
        maxChildTimeoutSeconds: 2 * 3600,
        maxMisfireGraceSeconds: 7 * 86_400,
    },
};

export type SchedulerConfigOverrides = Partial<Omit<SchedulerConfig, "limits">> & {
    limits?: Partial<SchedulerLimits>;
};

export function resolveSchedulerConfig(overrides: SchedulerConfigOverrides = {}): SchedulerConfig {
    const { limits, ...rest } = overrides;
    return {
        ...DEFAULT_SCHEDULER_CONFIG,
        ...rest,
        limits: { ...DEFAULT_SCHEDULER_CONFIG.limits, ...limits },
    };
}

/**
 * The least grace a slot needs under a loop that looks for due jobs every
 * `tickMs`: the value a host that runs the loop gives `minMisfireGraceMs`.
 * A working loop finds a slot up to one interval after its time, and a pass
 * that was slow, or had to step round a locked row, adds another; three
 * intervals covers both. Never less than the service's own default.
 */
export function minMisfireGraceForTick(tickMs: number): number {
    return Math.max(DEFAULT_SCHEDULER_CONFIG.minMisfireGraceMs, 3 * tickMs);
}

/** Delay before a failed send is due again: base, 2×base, 4×base … capped. */
export function dispatchBackoffMs(attempts: number, config: SchedulerConfig): number {
    return Math.min(
        config.dispatchBackoffBaseMs * 2 ** Math.max(0, attempts - 1),
        config.dispatchBackoffMaxMs
    );
}
