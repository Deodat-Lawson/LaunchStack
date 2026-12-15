/**
 * The fit check of a run's candidates, round by round: who is asked "would
 * this business buy this?", in which order, until the shortlist is full.
 *
 * With the fixed ranking a round checks the next companies down the list,
 * twice as many as there are open places. With a learner (./learn) a round is
 * small and the learner picks it: after each round it re-ranks everyone not
 * checked yet from the verdicts so far, and the highest ranked go next.
 *
 * A company an earlier run already has a verdict on, for the same question, is
 * not asked about again while that verdict stands (`standingVerdict`): when its
 * turn comes the kept verdict is the answer, at no cost.
 *
 * The model call is the `judge` port, so a run, a test and the experiment's
 * replay all go through this same loop.
 */
import { createHash } from "node:crypto";

import type { ShortlistLearner } from "./learn";
import { placeLabel } from "./locate";
import { judgeQuestionFor, type FitVerdict } from "./semantic";
import type { PartnerKind, ProgramIntent, ProgramRecord, Territory } from "./types";

export interface ShortlistCandidate {
    id: string;
    name: string;
    /** The company's own words, as the fit check reads them. */
    text: string;
}

/** Companies the fixed ranking checks per open shortlist place, each round down the list. */
export const JUDGE_POOL_FACTOR = 2;

/**
 * Companies checked per round when the ranking learns. One model call, and
 * small enough that a round's verdicts steer the next one. The experiment (E4,
 * batch-size runs) found 79.5 good companies in 100 checks with 5 per round
 * and 78.7 with 10, so the larger one is used and a run makes half the calls.
 */
export const LEARNING_ROUND = 10;

/** A list as the set it stands for: no repeats, in one order. */
const asSet = (items: readonly string[]): string[] => [...new Set(items)].sort();

/**
 * The question a run puts to the fit check about a segment: what the segment
 * sells, who buys it and as what, what rules a company out, where, and which
 * question it is (would it buy, or does it match a described kind of company:
 * the segment's intent). The
 * fit check's verdicts are kept under this key, so a rewritten segment, a
 * moved area or a run over one part of the segment starts afresh instead of
 * learning from answers to a different question. Lists count as sets:
 * reordering or repeating an entry asks the same thing. The seller's own profile is left out;
 * it is the same seller whatever its documents say this month.
 */
export function segmentKey(
    program: Pick<
        ProgramRecord,
        "offering" | "categories" | "constraints" | "partnerKinds" | "targetTerritories"
    > & { intent?: ProgramIntent },
    /** The run's own narrowing of the segment (its options), when it has one. */
    run?: {
        partnerKinds?: readonly PartnerKind[];
        territories?: readonly Territory[];
    } | null
): string {
    const kinds = run?.partnerKinds?.length ? run.partnerKinds : program.partnerKinds;
    const territories = run?.territories?.length ? run.territories : program.targetTerritories;
    return createHash("sha256")
        .update(
            JSON.stringify([
                program.offering.trim(),
                asSet(program.categories),
                program.constraints?.trim() ?? "",
                asSet(kinds),
                asSet(territories.map(placeLabel)),
                // A segment switched to "companies like this" asks whether a
                // company matches, not whether it would buy: its verdicts must
                // not answer the other question.
                judgeQuestionFor(program),
            ])
        )
        .digest("hex")
        .slice(0, 32);
}

/**
 * The key a verdict of the fit check after research is kept under. That check
 * asks about the one kind of buyer a company was filed under, in the areas it
 * names: every area of the run, as the run's look at the listings asks
 * (enrichCandidate works them out once, for the check and for this key).
 *
 * A yes to it is a yes to every question that asks for that kind among others,
 * in those areas or more, so it is kept under the run's key and the next run
 * of the segment starts from it. A no rules out that kind there and nothing
 * more, so on a run for several kinds of buyer it is kept under the narrower
 * question's own key, where it cannot stand in for the segment's answer. So is
 * a yes to a kind or area the run did not ask for. When the check asked what
 * the run asks, one kind in the same areas, the key is the same both ways.
 */
export function researchVerdictKey(args: {
    program: Parameters<typeof segmentKey>[0];
    /** The run's own narrowing of the segment (its options), when it has one. */
    run?: Parameters<typeof segmentKey>[1];
    /** What the check after research asked about: the relationship's kind, */
    kind: PartnerKind;
    /** and the areas it named. */
    territories: readonly Territory[];
    fit: boolean;
}): string {
    const { program, run, kind } = args;
    const asked = segmentKey(program, { partnerKinds: [kind], territories: args.territories });
    if (!args.fit) return asked;
    const kinds = run?.partnerKinds?.length ? run.partnerKinds : program.partnerKinds;
    const territories = run?.territories?.length ? run.territories : program.targetTerritories;
    const places = new Set(territories.map(placeLabel));
    const within = kinds.includes(kind) && args.territories.every(t => places.has(placeLabel(t)));
    return within ? segmentKey(program, run) : asked;
}

/** Days a kept verdict answers for before the company is read again. */
export const KEPT_VERDICT_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A verdict an earlier run kept on a company, under the question this run asks. */
export interface KeptVerdict {
    fit: boolean;
    reason?: string | null;
    /** `listing`: given on the company's listing. `research`: given on what research found. */
    basis: "listing" | "research";
    /** The listing the verdict was kept with, in the company's own words. */
    text: string;
    judgedAt: Date;
}

/**
 * Whether a kept verdict still answers for a company that was gathered again,
 * so the fit check is not asked about it a second time. The question is the
 * caller's to match: the verdict was kept under this run's segmentKey.
 *
 * - Given on the listing: it answers while the listing reads as it did then,
 *   for KEPT_VERDICT_DAYS. Other words are another question, and after that
 *   long a company may have changed without its listing saying so.
 * - A yes from research: for KEPT_VERDICT_DAYS, whatever the listing says now.
 *   Research read the company's own site, not the listing.
 * - A no from research stands. What ruled a company out (closed, another
 *   trade, somewhere else) seldom changes, and finding it out again costs a
 *   whole research run.
 *
 * Null: ask again.
 */
export function standingVerdict(
    kept: KeptVerdict,
    /** The company's listing as this run reads it (./semantic's companyText). */
    listing: string,
    now: Date = new Date()
): FitVerdict | null {
    const verdict: FitVerdict = { fit: kept.fit, reason: kept.reason ?? "" };
    if (kept.basis === "research" && !kept.fit) return verdict;
    const age = now.getTime() - kept.judgedAt.getTime();
    // Also a date that cannot be read: better one more question than a verdict of unknown age.
    if (!(age <= KEPT_VERDICT_DAYS * DAY_MS)) return null;
    if (kept.basis === "listing" && kept.text !== listing) return null;
    return verdict;
}

export interface FillShortlistArgs {
    /** Candidates in the fixed ranking's order, best first. */
    queue: readonly ShortlistCandidate[];
    /** Places on the shortlist. */
    wanted: number;
    /**
     * One round of fit checks. An id it leaves out was not judged: it is not
     * counted as checked or kept, and the check stops there as incomplete
     * (`unanswered`, `error`), as it does when the call fails.
     */
    judge: (batch: ShortlistCandidate[]) => Promise<Map<string, FitVerdict>>;
    /**
     * Verdicts already in hand, by id (`standingVerdict`). Such a company is
     * never put to `judge`: its turn comes where it would have come, and its
     * verdict is the answer, taken and taught to the learner exactly as the
     * judge's would be. So a round is the same companies' turns either way,
     * and when the judge would have said what the kept verdicts say, the list
     * is the very one a run that asks about everyone makes. (With `maxChecks`
     * the run can go further than that one: a verdict in hand is not a check.
     * A run does not set it.) Nobody jumps the queue for being known, and a
     * company nobody has judged yet gets its look as before.
     */
    known?: ReadonlyMap<string, FitVerdict> | null;
    /**
     * Re-ranks who is left from the verdicts so far, over the queue's indexes.
     * Null or absent: the fixed order.
     */
    learner?: Pick<ShortlistLearner, "next" | "observe" | "skip"> | null;
    /**
     * How well a candidate sits in the segment's area, by queue index; a higher
     * tier is worked through before a lower one is touched, as in the fixed
     * order. Only read with a learner: the queue is already in that order.
     */
    tierOf?: (index: number) => number;
    /** Companies per round with a learner. */
    roundSize?: number;
    /**
     * Stop after this many checks; absent, until the list is full or nobody is
     * left. A company answered from a verdict in hand is not a check.
     */
    maxChecks?: number;
}

export interface FillShortlistResult {
    /** Every company the fit check was asked about, in the order it was asked. */
    checked: string[];
    /** Every company answered from a verdict in hand (`known`), in the order its turn came. */
    known: string[];
    /** The verdicts that came back from `judge`, by id. Those in hand are the caller's own. */
    verdicts: Map<string, FitVerdict>;
    /** Companies judged a fit, now or by a verdict in hand. */
    kept: number;
    /** Rounds `judge` was asked. A round of nothing but verdicts in hand is not one. */
    rounds: number;
    /** Set when a round failed: everything seen before it stands. */
    error?: unknown;
    /**
     * Companies put to `judge` that came back without a verdict (an answer cut
     * short, ids rewritten). Not in `checked`: nobody read them. Any here also
     * sets `error`, so the check reads as incomplete, never as a clean pass.
     */
    unanswered: string[];
    /**
     * Set when the learner had nobody to offer while companies were still
     * waiting (numbers it could not rank): the fixed order took over from there.
     */
    learnerQuit?: boolean;
}

/** The fit check answered for only part of a round: the rest were not judged. */
export class UnansweredFitCheckError extends Error {
    constructor(readonly count: number) {
        super(`The fit check gave no verdict on ${count} compan${count === 1 ? "y" : "ies"}`);
        this.name = "UnansweredFitCheckError";
    }
}

export async function fillShortlist(args: FillShortlistArgs): Promise<FillShortlistResult> {
    const { queue, wanted } = args;
    const learner = args.learner ?? null;
    const known = args.known ?? null;
    const roundSize = Math.max(1, args.roundSize ?? LEARNING_ROUND);
    const maxChecks = args.maxChecks ?? Number.POSITIVE_INFINITY;
    const result: FillShortlistResult = {
        checked: [],
        known: [],
        unanswered: [],
        verdicts: new Map(),
        kept: 0,
        rounds: 0,
    };

    const tierOf = args.tierOf;
    const tiers =
        learner && tierOf
            ? [...new Set(queue.map((_, index) => tierOf(index)))].sort((a, b) => b - a)
            : [];
    let at = 0;
    /** Queue indexes whose turn has come: the fixed order steps over them. */
    const taken = new Uint8Array(queue.length);
    let turns = 0;
    const downTheQueue = (count: number): number[] => {
        const out: number[] = [];
        for (; out.length < count && at < queue.length; at++) if (taken[at] === 0) out.push(at);
        return out;
    };
    /** The companies whose turn is next, as queue indexes. */
    const pick = (count: number): number[] => {
        if (!learner || result.learnerQuit) return downTheQueue(count);
        const out: number[] = [];
        if (!tierOf) out.push(...learner.next(count));
        else
            for (const tier of tiers) {
                if (out.length >= count) break;
                out.push(...learner.next(count - out.length, index => tierOf(index) === tier));
            }
        if (out.length > 0 || turns >= queue.length) return out;
        // Companies are waiting and the learner offers none: it has numbers it
        // cannot rank. The fit check must not stop for that.
        result.learnerQuit = true;
        return downTheQueue(count);
    };
    /** What a verdict does to the list and to the learner, whoever gave it. */
    const settle = (index: number, verdict: FitVerdict): void => {
        learner?.observe(index, verdict.fit);
        if (verdict.fit) result.kept += 1;
    };

    try {
        // Until the shortlist is full or no one is left: a round of no's must
        // not end the run with an empty list.
        while (result.kept < wanted && result.checked.length < maxChecks) {
            const room = wanted - result.kept;
            const size = Math.min(
                learner ? Math.min(roundSize, room * JUDGE_POOL_FACTOR) : room * JUDGE_POOL_FACTOR,
                maxChecks - result.checked.length
            );
            const indexes = pick(size);
            if (indexes.length === 0) break;
            for (const index of indexes) taken[index] = 1;
            turns += indexes.length;
            // A round is the same companies' turns with or without verdicts in
            // hand; the judge hears only of those nobody has a verdict on.
            const batch = indexes
                .map(index => queue[index]!)
                .filter(candidate => !known?.has(candidate.id));
            /**
             * Everyone's verdict in the order of their turns, so the learner is
             * taught as a run that asked about them all would teach it. Without
             * answers (the call failed) only the verdicts in hand are taken.
             */
            const settleRound = (answers: ReadonlyMap<string, FitVerdict> | null): void => {
                for (const index of indexes) {
                    const candidate = queue[index]!;
                    const inHand = known?.get(candidate.id);
                    if (inHand) {
                        result.known.push(candidate.id);
                        settle(index, inHand);
                        continue;
                    }
                    if (!answers) continue;
                    const verdict = answers.get(candidate.id);
                    if (!verdict) {
                        // Not judged: neither a yes nor a check. Its place
                        // stays open, and the learner hears nothing of it.
                        result.unanswered.push(candidate.id);
                        learner?.skip(index);
                        continue;
                    }
                    result.checked.push(candidate.id);
                    result.verdicts.set(candidate.id, verdict);
                    settle(index, verdict);
                }
            };
            let answers: ReadonlyMap<string, FitVerdict> = new Map();
            if (batch.length > 0) {
                try {
                    answers = await args.judge(batch);
                } catch (error) {
                    // What was in hand stands whatever became of the call.
                    settleRound(null);
                    throw error;
                }
                result.rounds += 1;
            }
            settleRound(answers);
            if (result.unanswered.length > 0)
                throw new UnansweredFitCheckError(result.unanswered.length);
        }
    } catch (error) {
        result.error = error;
    }
    return result;
}
