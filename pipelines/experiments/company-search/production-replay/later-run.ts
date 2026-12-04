/**
 * "A later run starts from the verdicts it kept", replayed on real fit-check
 * verdicts.
 *
 * A pool is split in two at random. Run 1 works through the first half with
 * production's loop and learner until its shortlist is full; every verdict it
 * got is kept, as a run keeps them (src/distribution/db.ts). Run 2 then meets
 * the other half, companies it has never seen, three ways:
 *
 *   today    the fixed ranking, production's loop as it was
 *   fresh    the learner, starting from nothing
 *   seeded   the learner, starting from run 1's kept verdicts
 *
 * What a check answers is the recorded verdict of production's fit check
 * (verdicts.ts), and a company is good when that verdict was yes.
 *
 * And "the same segment run again": a second run gathers companies the first
 * one met, and the kept verdicts that still stand answer for them
 * (src/distribution/shortlist.ts, `known`). Two pools:
 *
 *   same     the first run's half again
 *   halfNew  half of that half, and as many companies it has never seen
 *
 * each filled two ways from the same start (the learner, from run 1's kept
 * verdicts):
 *
 *   asksAgain    everyone whose turn comes is put to the fit check, as a run
 *                did before kept verdicts were taken as answers
 *   keptAnswers  a company run 1 has a verdict on is not asked about
 *
 * Every kept verdict stands here: the replay's listings do not change and no
 * time passes. So the saving is what a run spares when the same companies
 * come back as they were; a listing that reads differently, or a verdict
 * older than its limit, is asked about again and saves nothing.
 */
import {
    learnerOverFeatures,
    shortlistFeatures,
    type EarlierVerdict,
} from "../../../src/distribution/learn";
import type { FitVerdict } from "../../../src/distribution/semantic";
import {
    fillShortlist,
    type FillShortlistArgs,
    type ShortlistCandidate,
} from "../../../src/distribution/shortlist";
import { mean, round } from "../e4-whom-to-check/stats";
import { bootstrapMean } from "../lib/stats";
import { createRng, hashSeed } from "../lib/rng";
import { SHORTLIST, type PreparedSegment } from "./shortlist-replay";

export const LATER_ARMS = ["today", "fresh", "seeded"] as const;
export type LaterArm = (typeof LATER_ARMS)[number];

export const AGAIN_POOLS = ["same", "halfNew"] as const;
export type AgainPool = (typeof AGAIN_POOLS)[number];

/** Companies the fit check reads per model call (src/distribution/judge.ts). */
const COMPANIES_PER_CALL = 20;

interface Interval {
    mean: number;
    lo: number;
    hi: number;
}

/** A second run over companies the first one met; every figure a mean over seeds. */
export interface AgainSummary {
    /** Companies the second run gathers. */
    pool: number;
    /** Of those, the ones the first run kept a verdict on. */
    met: number;
    /** Until 25 places are full: companies the fit check is asked about, and its model calls. */
    asksAgain: { asked: number; calls: number };
    /** The same, and the turns a kept verdict answered instead. */
    keptAnswers: { asked: number; calls: number; known: number };
    /** asksAgain minus keptAnswers, paired by seed, with a 95% interval over seeds. */
    saved: { asked: Interval; calls: Interval };
    /** The share of asksAgain's companies the kept verdicts spare, on the means. */
    savedShare: number;
    /**
     * Places, of 25, that hold the same company on both lists (the best ranked
     * of each run's companies with no "no", as a run shortlists them). All 25:
     * a kept verdict is taken at the company's turn and taught to the learner
     * as the fit check's answer would be, so the turns are the same.
     */
    sameList: number;
}

const BUDGETS = [10, 25, 50] as const;
type Metric = "found10" | "found25" | "found50" | "spent";

export interface LaterRunSummary {
    seeds: number;
    /** Companies in each half. */
    half: number;
    /** Verdicts run 1 kept, mean over seeds. */
    kept: number;
    /** Run 2, mean over seeds: yes's in its first 10, 25 and 50 checks, and checks spent to fill 25 places. */
    arms: Record<LaterArm, Record<Metric, number>>;
    /** Seeded minus fresh, paired by seed, with a 95% interval over seeds. */
    seededMinusFresh: Record<Metric, { mean: number; lo: number; hi: number }>;
    /** The same segment run again, over companies the first run met. */
    again: Record<AgainPool, AgainSummary>;
}

interface Outcome {
    found: number[];
    spent: number;
}

/** One figure per seed, for a second run over companies the first one met. */
interface AgainTally {
    pool: number[];
    met: number[];
    asked: number[];
    calls: number[];
    knownAsked: number[];
    knownCalls: number[];
    known: number[];
    sameList: number[];
}
const tally = (): AgainTally => ({
    pool: [],
    met: [],
    asked: [],
    calls: [],
    knownAsked: [],
    knownCalls: [],
    known: [],
    sameList: [],
});

export async function runLaterRunReplay(
    prepared: PreparedSegment,
    seeds: readonly number[]
): Promise<LaterRunSummary> {
    const { pool, relevance, vectors } = prepared;
    const verdicts = prepared.reveals ?? prepared.labels;
    const judge: FillShortlistArgs["judge"] = async batch =>
        new Map<string, FitVerdict>(
            batch.map(c => [c.id, { fit: verdicts[Number(c.id)] === 1, reason: "" }])
        );
    /** A half in today's order: relevance, ties in the split's order. */
    const queueOf = (indexes: number[]): number[] =>
        indexes
            .map((index, at) => ({ index, at }))
            .sort((a, b) => relevance[b.index]! - relevance[a.index]! || a.at - b.at)
            .map(entry => entry.index);
    const candidates = (order: number[]): ShortlistCandidate[] =>
        order.map(i => ({ id: String(i), name: "", text: "" }));

    const runs = Object.fromEntries(LATER_ARMS.map(arm => [arm, [] as Outcome[]])) as Record<
        LaterArm,
        Outcome[]
    >;
    const kept: number[] = [];
    let half = 0;
    const again: Record<AgainPool, AgainTally> = { same: tally(), halfNew: tally() };
    /** A run's shortlist: its best ranked companies with no "no", as production takes them. */
    const listOf = (turns: readonly string[]): Set<string> =>
        new Set(
            turns
                .filter(id => verdicts[Number(id)] === 1)
                .map(id => Number(id))
                .sort((a, b) => relevance[b]! - relevance[a]! || a - b)
                .slice(0, SHORTLIST)
                .map(String)
        );
    for (const seed of seeds) {
        const shuffled = createRng(hashSeed(`${pool.spec.id}|later-run|${seed}`)).shuffle(
            Array.from({ length: pool.size }, (_, i) => i)
        );
        half = Math.floor(pool.size / 2);
        const first = queueOf(shuffled.slice(0, half));
        const second = queueOf(shuffled.slice(half, 2 * half));

        // Run 1: the learner from nothing, until its shortlist is full.
        const one = await fillShortlist({
            queue: candidates(first),
            wanted: SHORTLIST,
            judge,
            learner: learnerOverFeatures(
                await shortlistFeatures({
                    vectors: first.map(i => vectors[i]!),
                    relevance: first.map(i => relevance[i]!),
                })
            ),
        });
        const earlier: EarlierVerdict[] = one.checked.map(id => ({
            vector: vectors[Number(id)]!,
            relevance: relevance[Number(id)]!,
            good: verdicts[Number(id)] === 1,
        }));
        kept.push(earlier.length);

        // Run 2 on the other half.
        const features = {
            fresh: await shortlistFeatures({
                vectors: second.map(i => vectors[i]!),
                relevance: second.map(i => relevance[i]!),
            }),
            seeded: await shortlistFeatures({
                vectors: second.map(i => vectors[i]!),
                relevance: second.map(i => relevance[i]!),
                earlier,
            }),
        };
        for (const arm of LATER_ARMS) {
            const learnerFor = (): FillShortlistArgs["learner"] =>
                arm === "today" ? null : learnerOverFeatures(features[arm]);
            const long = await fillShortlist({
                queue: candidates(second),
                wanted: second.length + 1,
                judge,
                learner: learnerFor(),
                maxChecks: Math.max(...BUDGETS),
            });
            const found = BUDGETS.map(
                budget =>
                    long.checked.slice(0, budget).filter(id => verdicts[Number(id)] === 1).length
            );
            const filled = await fillShortlist({
                queue: candidates(second),
                wanted: SHORTLIST,
                judge,
                learner: learnerFor(),
            });
            runs[arm].push({ found, spent: filled.checked.length });
        }

        // The same segment run again: companies run 1 met come back.
        const met = new Map<string, FitVerdict>(
            one.checked.map(id => [id, { fit: verdicts[Number(id)] === 1, reason: "" }])
        );
        const quarter = Math.floor(half / 2);
        const pools: Record<AgainPool, number[]> = {
            same: first,
            halfNew: queueOf([
                ...shuffled.slice(0, quarter),
                ...shuffled.slice(half, half + (half - quarter)),
            ]),
        };
        for (const name of AGAIN_POOLS) {
            const order = pools[name];
            const queue = candidates(order);
            // Both ways start as a run starts: the learner, from every verdict run 1 kept.
            const start = await shortlistFeatures({
                vectors: order.map(i => vectors[i]!),
                relevance: order.map(i => relevance[i]!),
                earlier,
            });
            const fill = async (known: ReadonlyMap<string, FitVerdict> | null) => {
                let calls = 0;
                const outcome = await fillShortlist({
                    queue,
                    wanted: SHORTLIST,
                    judge: async batch => {
                        calls += Math.ceil(batch.length / COMPANIES_PER_CALL);
                        return judge(batch);
                    },
                    learner: learnerOverFeatures(start),
                    known,
                });
                return { outcome, calls };
            };
            const asks = await fill(null);
            const answers = await fill(met);
            const listA = listOf(asks.outcome.checked);
            const listB = listOf([...answers.outcome.known, ...answers.outcome.checked]);
            const into = again[name];
            into.pool.push(order.length);
            into.met.push(order.filter(i => met.has(String(i))).length);
            into.asked.push(asks.outcome.checked.length);
            into.calls.push(asks.calls);
            into.knownAsked.push(answers.outcome.checked.length);
            into.knownCalls.push(answers.calls);
            into.known.push(answers.outcome.known.length);
            into.sameList.push([...listA].filter(id => listB.has(id)).length);
        }
    }

    const valuesOf = (arm: LaterArm, metric: Metric): number[] =>
        metric === "spent"
            ? runs[arm].map(o => o.spent)
            : runs[arm].map(o => o.found[BUDGETS.indexOf(Number(metric.slice(5)) as 10)]!);
    const metrics: Metric[] = ["found10", "found25", "found50", "spent"];
    const paired = (a: readonly number[], b: readonly number[]): Interval => {
        const interval = bootstrapMean(
            a.map((v, i) => v - b[i]!),
            { resamples: 2_000, seed: 20261127 }
        );
        return {
            mean: round(interval.mean, 2),
            lo: round(interval.lo, 2),
            hi: round(interval.hi, 2),
        };
    };
    return {
        seeds: seeds.length,
        half,
        kept: round(mean(kept), 1),
        arms: Object.fromEntries(
            LATER_ARMS.map(arm => [
                arm,
                Object.fromEntries(
                    metrics.map(metric => [metric, round(mean(valuesOf(arm, metric)), 2)])
                ),
            ])
        ) as LaterRunSummary["arms"],
        seededMinusFresh: Object.fromEntries(
            metrics.map(metric => {
                const seeded = valuesOf("seeded", metric);
                const fresh = valuesOf("fresh", metric);
                const interval = bootstrapMean(
                    seeded.map((v, i) => v - fresh[i]!),
                    { resamples: 2_000, seed: 20261126 }
                );
                return [
                    metric,
                    {
                        mean: round(interval.mean, 2),
                        lo: round(interval.lo, 2),
                        hi: round(interval.hi, 2),
                    },
                ];
            })
        ) as LaterRunSummary["seededMinusFresh"],
        again: Object.fromEntries(
            AGAIN_POOLS.map(name => {
                const of = again[name];
                const asked = mean(of.asked);
                const knownAsked = mean(of.knownAsked);
                const summary: AgainSummary = {
                    pool: round(mean(of.pool), 1),
                    met: round(mean(of.met), 1),
                    asksAgain: { asked: round(asked, 2), calls: round(mean(of.calls), 2) },
                    keptAnswers: {
                        asked: round(knownAsked, 2),
                        calls: round(mean(of.knownCalls), 2),
                        known: round(mean(of.known), 2),
                    },
                    saved: {
                        asked: paired(of.asked, of.knownAsked),
                        calls: paired(of.calls, of.knownCalls),
                    },
                    savedShare: asked > 0 ? round(1 - knownAsked / asked, 3) : 0,
                    sameList: round(mean(of.sameList), 2),
                };
                return [name, summary];
            })
        ) as LaterRunSummary["again"],
    };
}
