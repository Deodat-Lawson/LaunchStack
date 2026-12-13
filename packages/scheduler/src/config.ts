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
    /** Due jobs read per page as a pass walks through them. */
    tickBatchSize: number;
    /**
     * One pass tries at most this many jobs, and works for at most this long,
     * before it returns and says there is more. The next pass carries on from
     * where it stopped, so the budget bounds a pass, not what gets done.
     */
    tickPassMaxJobs: number;
    tickPassMaxMs: number;
    /**
     * A job whose own transaction keeps failing is left alone by this process
     * for base, 2×base, 4×base … up to max between tries, so a bad row is not
     * hammered. The jobs behind it are reached regardless. A failure of the
     * database as a whole is not counted against the job.
     */
    tickRetryBaseMs: number;
    tickRetryMaxMs: number;
    /**
     * While the loop works through due jobs without a pause, a slot that came
     * due in that time is waiting its turn, not missed. This is the most of
     * that waiting that is forgiven; beyond it lateness counts again.
     */
    tickBusyAllowanceMs: number;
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
    /** How long a cancel waits for Inngest to take the notice before it returns without. */
    cancelNotifyTimeoutMs: number;
    /**
     * How close to its run's deadline a child must be before "its function
     * gave up" is no longer believed. A parent is woken early only when every
     * child's function has ended, so before the deadline a child without an
     * outcome gave up. At the deadline the wait simply ran out, and the child
     * may be hard at work. Which side of the deadline the parent woke on is
     * read off a clock, so the last few seconds before it count as after.
     */
    gaveUpMarginMs: number;
    /**
     * The longest the reconciler waits for a row another session holds
     * before it leaves that run for its next pass.
     */
    reconcileLockWaitMs: number;
    /**
     * A job's slot, or a run that is due to be ended, that this process has
     * found held by another session for this long is reported: logged, and
     * counted in what the passes return. Nothing is done about it: the row
     * is simply taken when it is let go.
     */
    heldRowReportMs: number;
    /**
     * The longest one phase may work, whatever its run or child was given.
     * A phase is one Inngest step, and Inngest gives up on a step after two
     * hours and runs it again; a phase has to end before that.
     */
    phaseMaxMs: number;
    /**
     * How many times a phase's work (a run's first or last phase, or a
     * child) may be started before a fault nobody classified ends it. Only
     * attempts that reached a worker count: the host's retries ride out a
     * worker that is down, and a fault in the work itself still costs at
     * most this many rounds of model calls.
     */
    phaseAttempts: number;
    limits: SchedulerLimits;
}

export const DEFAULT_SCHEDULER_CONFIG: SchedulerConfig = {
    tickBatchSize: 25,
    tickPassMaxJobs: 2_000,
    tickPassMaxMs: 2_000,
    tickRetryBaseMs: 5_000,
    tickRetryMaxMs: 5 * 60_000,
    tickBusyAllowanceMs: 5 * 60_000,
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
    cancelNotifyTimeoutMs: 5_000,
    gaveUpMarginMs: 5_000,
    reconcileLockWaitMs: 250,
    heldRowReportMs: 60_000,
    phaseMaxMs: 110 * 60_000,
    phaseAttempts: 3,
    limits: {
        maxChildren: 12,
        maxInputBytes: 64 * 1024,
        maxResultBytes: 512 * 1024,
        maxJobsPerCompany: 1000,
        minIntervalSeconds: 60,
        maxIntervalSeconds: 366 * 86_400,
        maxRunTimeoutSeconds: 6 * 3600,
        // Under Inngest's two hours for one step, with room to record the outcome.
        maxChildTimeoutSeconds: 110 * 60,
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
