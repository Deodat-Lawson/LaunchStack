import { describe, expect, it } from "vitest";

import { createShortlistLearner } from "./learn";
import type { FitVerdict } from "./semantic";
import {
    fillShortlist,
    UnansweredFitCheckError,
    KEPT_VERDICT_DAYS,
    LEARNING_ROUND,
    researchVerdictKey,
    segmentKey,
    standingVerdict,
    type KeptVerdict,
    type ShortlistCandidate,
} from "./shortlist";
import type { PartnerKind } from "./types";

const candidates = (count: number): ShortlistCandidate[] =>
    Array.from({ length: count }, (_, i) => ({ id: `c${i}`, name: `Company ${i}`, text: `c${i}` }));

/** A judge that answers from a rule and remembers what each round asked. */
function judgeBy(fit: (id: string) => boolean | undefined) {
    const rounds: string[][] = [];
    const judge = async (batch: ShortlistCandidate[]): Promise<Map<string, FitVerdict>> => {
        rounds.push(batch.map(c => c.id));
        const out = new Map<string, FitVerdict>();
        for (const c of batch) {
            const verdict = fit(c.id);
            if (verdict !== undefined) out.set(c.id, { fit: verdict, reason: verdict ? "" : "no" });
        }
        return out;
    };
    return { judge, rounds };
}

describe("segmentKey", () => {
    const segment = {
        offering: "Picking robots for fulfilment warehouses",
        categories: ["fulfilment", "3PL"],
        constraints: null,
        partnerKinds: ["distributor", "retailer"] as PartnerKind[],
        targetTerritories: [{ country: "NL" }, { country: "BE", region: "Flanders" }],
    };

    it("is the same for the same question, however it is written down", () => {
        expect(segmentKey(segment)).toBe(
            segmentKey({ ...segment, offering: `  ${segment.offering}\n`, constraints: "" })
        );
        // Lists are sets: another order, or an entry given twice, asks the same thing.
        expect(segmentKey(segment)).toBe(
            segmentKey({
                ...segment,
                categories: ["3PL", "fulfilment", "3PL"],
                partnerKinds: ["retailer", "distributor", "retailer"],
                targetTerritories: [
                    { country: "BE", region: "Flanders" },
                    { country: "NL" },
                    { country: "NL" },
                ],
            })
        );
        expect(segmentKey(segment)).toMatch(/^[0-9a-f]{32}$/);
    });

    it("keeps a segment that asks whether companies match apart from one that asks who would buy", () => {
        // The default intent asks the buyer question, whether or not it is set.
        expect(segmentKey({ ...segment, intent: "partners" })).toBe(segmentKey(segment));
        const asMatch = segmentKey({ ...segment, intent: "companies" });
        expect(asMatch).not.toBe(segmentKey(segment));
        // And so do the keys research's verdicts go under.
        const territories = [{ country: "NL" }];
        expect(
            researchVerdictKey({
                program: { ...segment, intent: "companies" },
                kind: "distributor",
                territories,
                fit: false,
            })
        ).not.toBe(
            researchVerdictKey({ program: segment, kind: "distributor", territories, fit: false })
        );
    });

    it("changes when what is sold, who buys it, what rules a company out or where changes", () => {
        const keys = new Set([
            segmentKey(segment),
            segmentKey({ ...segment, offering: "Shelving for fulfilment warehouses" }),
            segmentKey({ ...segment, categories: ["fulfilment"] }),
            segmentKey({ ...segment, constraints: "No companies under ten people" }),
            segmentKey({ ...segment, partnerKinds: ["distributor"] }),
            segmentKey({ ...segment, targetTerritories: [{ country: "BE" }] }),
            segmentKey({ ...segment, targetTerritories: [{ country: "NL" }, { country: "BE" }] }),
        ]);
        expect(keys.size).toBe(7);
    });

    it("is the run's own question when a run narrows the segment", () => {
        const narrowed = segmentKey(segment, {
            territories: [{ country: "NL" }],
            partnerKinds: ["distributor"],
        });
        expect(narrowed).not.toBe(segmentKey(segment));
        expect(narrowed).toBe(
            segmentKey({
                ...segment,
                targetTerritories: [{ country: "NL" }],
                partnerKinds: ["distributor"],
            })
        );
        // Options that narrow nothing leave the segment's own key.
        expect(segmentKey(segment, { territories: [], partnerKinds: undefined })).toBe(
            segmentKey(segment)
        );
        expect(segmentKey(segment, null)).toBe(segmentKey(segment));
    });
});

describe("researchVerdictKey", () => {
    const segment = {
        offering: "Picking robots for fulfilment warehouses",
        categories: ["fulfilment", "3PL"],
        constraints: null,
        partnerKinds: ["distributor", "retailer"] as PartnerKind[],
        targetTerritories: [{ country: "NL" }, { country: "BE", region: "Flanders" }],
    };
    const netherlands = { country: "NL" };
    const distributor: PartnerKind = "distributor";
    /** A check about a distributor in the Netherlands alone. */
    const narrower = segmentKey(segment, {
        partnerKinds: [distributor],
        territories: [netherlands],
    });

    it("is the run's key either way when the run asks for one kind in one area", () => {
        const run = { partnerKinds: [distributor], territories: [netherlands] };
        const asked = { program: segment, run, kind: distributor, territories: [netherlands] };
        expect(segmentKey(segment, run)).toBe(narrower);
        expect(researchVerdictKey({ ...asked, fit: true })).toBe(narrower);
        expect(researchVerdictKey({ ...asked, fit: false })).toBe(narrower);
    });

    it("keeps a yes under the run's wider key and a no under the narrower question's", () => {
        // The run asks for both kinds in both areas.
        const asked = { program: segment, kind: distributor, territories: [netherlands] };
        expect(narrower).not.toBe(segmentKey(segment));
        expect(researchVerdictKey({ ...asked, fit: true })).toBe(segmentKey(segment));
        expect(researchVerdictKey({ ...asked, fit: false })).toBe(narrower);
        // A run over one kind in both areas is still wider than what research asked.
        const run = { partnerKinds: [distributor] };
        expect(segmentKey(segment, run)).not.toBe(narrower);
        expect(researchVerdictKey({ ...asked, run, fit: true })).toBe(segmentKey(segment, run));
        expect(researchVerdictKey({ ...asked, run, fit: false })).toBe(narrower);
    });

    it("keeps a yes the run did not ask about under the narrower question's key", () => {
        const asked = { program: segment, kind: distributor, territories: [netherlands] };
        // The check named an area this run does not cover.
        const elsewhere = { territories: [{ country: "BE", region: "Flanders" }] };
        expect(researchVerdictKey({ ...asked, run: elsewhere, fit: true })).toBe(narrower);
        // The check asked about a kind this run does not ask for.
        const otherKind = { partnerKinds: ["retailer"] as PartnerKind[] };
        expect(researchVerdictKey({ ...asked, run: otherKind, fit: true })).toBe(narrower);
    });

    it("is keyed by every area of the run when the check names them all", () => {
        // What the check after research names: every area of the run.
        const everyArea = segment.targetTerritories;
        const asked = { program: segment, kind: distributor, territories: everyArea };
        const allAreas = segmentKey(segment, { partnerKinds: [distributor] });
        expect(allAreas).not.toBe(narrower);
        expect(researchVerdictKey({ ...asked, fit: false })).toBe(allAreas);
        // The areas named are a set, as in the run's own key.
        const reversed = [...everyArea].reverse();
        expect(researchVerdictKey({ ...asked, territories: reversed, fit: false })).toBe(allAreas);
        // A yes for "in any of the areas" answers a run over all of them,
        expect(researchVerdictKey({ ...asked, fit: true })).toBe(segmentKey(segment));
        // and a run for that one kind was asked the very same question: one key both ways.
        const oneKind = { partnerKinds: [distributor] };
        expect(segmentKey(segment, oneKind)).toBe(allAreas);
        expect(researchVerdictKey({ ...asked, run: oneKind, fit: true })).toBe(allAreas);
        expect(researchVerdictKey({ ...asked, run: oneKind, fit: false })).toBe(allAreas);
        // A run over one of the areas is not answered by a yes for "any of them".
        const oneArea = { territories: [netherlands] };
        expect(researchVerdictKey({ ...asked, run: oneArea, fit: true })).toBe(allAreas);
    });
});

describe("standingVerdict", () => {
    const now = new Date("2026-11-27T12:00:00Z");
    const daysAgo = (days: number): Date => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const LISTING = "Operator 1. Fulfilment warehouses operator.";
    const kept = (over: Partial<KeptVerdict> = {}): KeptVerdict => ({
        fit: true,
        reason: "Runs a warehouse.",
        basis: "listing",
        text: LISTING,
        judgedAt: daysAgo(10),
        ...over,
    });

    it("answers from a verdict on the same listing, yes or no", () => {
        expect(standingVerdict(kept(), LISTING, now)).toEqual({
            fit: true,
            reason: "Runs a warehouse.",
        });
        expect(standingVerdict(kept({ fit: false, reason: null }), LISTING, now)).toEqual({
            fit: false,
            reason: "",
        });
    });

    it("asks again once a verdict on the listing is older than the limit", () => {
        const last = daysAgo(KEPT_VERDICT_DAYS);
        const over = daysAgo(KEPT_VERDICT_DAYS + 1);
        expect(standingVerdict(kept({ judgedAt: last }), LISTING, now)?.fit).toBe(true);
        expect(standingVerdict(kept({ judgedAt: over }), LISTING, now)).toBeNull();
        // A no given on the listing alone runs out the same way.
        expect(standingVerdict(kept({ fit: false, judgedAt: last }), LISTING, now)?.fit).toBe(
            false
        );
        expect(standingVerdict(kept({ fit: false, judgedAt: over }), LISTING, now)).toBeNull();
    });

    it("asks again when the listing reads differently from what was judged", () => {
        const reworded = "Operator 1. Web design studio.";
        expect(standingVerdict(kept(), reworded, now)).toBeNull();
        expect(standingVerdict(kept({ fit: false }), reworded, now)).toBeNull();
    });

    it("takes a yes from research whatever the listing says, until the limit", () => {
        const researched = kept({ basis: "research", text: "Operator 1 BV. (warehousing)" });
        expect(standingVerdict(researched, LISTING, now)?.fit).toBe(true);
        expect(
            standingVerdict(
                { ...researched, judgedAt: daysAgo(KEPT_VERDICT_DAYS + 1) },
                LISTING,
                now
            )
        ).toBeNull();
    });

    it("lets a no from research stand, however old and whatever the listing says", () => {
        const ruledOut = kept({
            basis: "research",
            fit: false,
            reason: "Closed last year.",
            text: "Operator 1 BV. (warehousing)",
            judgedAt: daysAgo(3 * 365),
        });
        expect(standingVerdict(ruledOut, LISTING, now)).toEqual({
            fit: false,
            reason: "Closed last year.",
        });
    });

    it("asks again when a verdict's date cannot be read", () => {
        expect(standingVerdict(kept({ judgedAt: new Date("never") }), LISTING, now)).toBeNull();
    });
});

describe("fillShortlist with the fixed ranking", () => {
    it("checks twice the open places per round, down the list, until the list is full", async () => {
        const { judge, rounds } = judgeBy(id => Number(id.slice(1)) % 2 === 0);
        const result = await fillShortlist({ queue: candidates(40), wanted: 5, judge });
        // Round 1: ten companies, five fit. The list is full.
        expect(rounds).toEqual([Array.from({ length: 10 }, (_, i) => `c${i}`)]);
        expect(result.kept).toBe(5);
        expect(result.rounds).toBe(1);
        expect(result.checked).toHaveLength(10);
    });

    it("goes on down the ranking after a round of no's", async () => {
        const { judge, rounds } = judgeBy(id => Number(id.slice(1)) >= 6);
        const result = await fillShortlist({ queue: candidates(12), wanted: 3, judge });
        expect(rounds.map(r => r.length)).toEqual([6, 6]);
        expect(result.kept).toBe(6);
        expect([...result.verdicts.values()].filter(v => !v.fit)).toHaveLength(6);
    });

    it("ends when nobody is left", async () => {
        const { judge } = judgeBy(() => false);
        const result = await fillShortlist({ queue: candidates(7), wanted: 5, judge });
        expect(result.checked).toHaveLength(7);
        expect(result.kept).toBe(0);
    });

    it("does not keep a company the judge did not answer for, and stops as incomplete", async () => {
        const { judge } = judgeBy(id => (id === "c1" ? undefined : false));
        const result = await fillShortlist({ queue: candidates(4), wanted: 2, judge });
        expect(result.kept).toBe(0);
        expect(result.verdicts.has("c1")).toBe(false);
        expect(result.checked).not.toContain("c1");
        expect(result.unanswered).toEqual(["c1"]);
        expect(result.error).toBeInstanceOf(UnansweredFitCheckError);
    });

    it("keeps what it saw when a round fails", async () => {
        let calls = 0;
        const result = await fillShortlist({
            queue: candidates(20),
            wanted: 4,
            judge: async batch => {
                calls += 1;
                if (calls === 2) throw new Error("model down");
                return new Map(batch.map(c => [c.id, { fit: false, reason: "no" }]));
            },
        });
        expect(result.error).toBeInstanceOf(Error);
        expect(result.checked).toHaveLength(8);
        expect(result.rounds).toBe(1);
    });
});

describe("fillShortlist with a learner", () => {
    /** Forty companies of two kinds; only the second kind fits, and relevance favours the first. */
    function pool() {
        const vectors: number[][] = [];
        const relevance: number[] = [];
        for (let i = 0; i < 40; i++) {
            const second = i >= 20;
            const v = Array.from({ length: 8 }, (_, a) => Math.sin(i * 7 + a * 3) * 0.2);
            v[second ? 1 : 0]! += 1;
            vectors.push(v);
            relevance.push(second ? 0.2 - (i - 20) * 0.001 : 0.3 - i * 0.001);
        }
        return { vectors, relevance, queue: candidates(40) };
    }
    const fits = (id: string): boolean => Number(id.slice(1)) >= 20;

    it("asks in small rounds and turns to the kind the verdicts favour", async () => {
        const { vectors, relevance, queue } = pool();
        const fixed = judgeBy(fits);
        const before = await fillShortlist({
            queue,
            wanted: 10,
            judge: fixed.judge,
            maxChecks: 30,
        });
        const learner = await createShortlistLearner({ vectors, relevance });
        const learning = judgeBy(fits);
        const after = await fillShortlist({
            queue,
            wanted: 10,
            judge: learning.judge,
            learner,
            maxChecks: 30,
        });
        expect(learning.rounds[0]).toHaveLength(LEARNING_ROUND);
        // The fixed ranking spends its first twenty checks on the kind that never fits.
        expect(before.kept).toBeLessThan(after.kept);
        // A round may overshoot the open places, as with the fixed ranking.
        expect(after.kept).toBeGreaterThanOrEqual(10);
        expect(after.checked.length).toBeLessThan(30);
        expect(learner.learnedFrom).toBe(after.checked.length);
    });

    it("shrinks the last rounds to twice the open places", async () => {
        const { vectors, relevance, queue } = pool();
        const learner = await createShortlistLearner({ vectors, relevance });
        const { judge, rounds } = judgeBy(() => true);
        await fillShortlist({ queue, wanted: 12, judge, learner });
        // Ten fit, then two places are open: four are asked, not ten.
        expect(rounds.map(r => r.length)).toEqual([10, 4]);
    });

    it("works through a higher area tier before touching a lower one", async () => {
        const { vectors, relevance, queue } = pool();
        const learner = await createShortlistLearner({ vectors, relevance });
        const { judge, rounds } = judgeBy(fits);
        // The first kind is confirmed in the area, the second is not.
        await fillShortlist({
            queue,
            wanted: 5,
            judge,
            learner,
            tierOf: index => (index < 20 ? 2 : 1),
        });
        const asked = rounds.flat().map(id => Number(id.slice(1)));
        const firstLow = asked.findIndex(i => i >= 20);
        expect(firstLow).toBe(20);
        expect(asked.slice(0, 20).every(i => i < 20)).toBe(true);
    });

    it("does not learn from a company the judge did not answer for", async () => {
        const { vectors, relevance, queue } = pool();
        const learner = await createShortlistLearner({ vectors, relevance });
        // Whoever is asked about first gets no answer.
        let unanswered: string | null = null;
        const { judge } = judgeBy(id => {
            unanswered ??= id;
            return id === unanswered ? undefined : fits(id);
        });
        const result = await fillShortlist({ queue, wanted: 3, judge, learner, maxChecks: 10 });
        // Not judged is not checked: it is reported, and the check stops as incomplete.
        expect(result.unanswered).toEqual([unanswered]);
        expect(result.checked).not.toContain(unanswered);
        expect(result.verdicts.has(unanswered!)).toBe(false);
        expect(result.error).toBeInstanceOf(UnansweredFitCheckError);
        expect(learner.learnedFrom).toBe(result.checked.length);
    });

    it("goes on down the fixed order when the learner has nobody to offer", async () => {
        const { vectors, relevance, queue } = pool();
        const real = await createShortlistLearner({ vectors, relevance });
        // A learner that ranks one round and then loses its footing.
        let calls = 0;
        const learner = {
            next: (count: number, among?: (index: number) => boolean) =>
                calls++ === 0 ? real.next(count, among) : [],
            observe: real.observe.bind(real),
            skip: real.skip.bind(real),
        };
        const { judge, rounds } = judgeBy(fits);
        const result = await fillShortlist({ queue, wanted: 10, judge, learner });

        expect(result.learnerQuit).toBe(true);
        expect(result.error).toBeUndefined();
        expect(result.kept).toBeGreaterThanOrEqual(10);
        // Nobody is asked about twice, and after the first round the order is the queue's.
        const asked = rounds.flat();
        expect(new Set(asked).size).toBe(asked.length);
        const later = rounds
            .slice(1)
            .flat()
            .map(id => Number(id.slice(1)));
        expect(later).toEqual([...later].sort((a, b) => a - b));
        const first = new Set(rounds[0]);
        expect(later[0]).toBe(queue.findIndex(c => !first.has(c.id)));
    });

    it("does not report a learner that simply ran out of companies", async () => {
        const { vectors, relevance, queue } = pool();
        const learner = await createShortlistLearner({ vectors, relevance });
        const { judge } = judgeBy(() => false);
        const result = await fillShortlist({ queue, wanted: 5, judge, learner });
        expect(result.checked).toHaveLength(queue.length);
        expect(result.learnerQuit).toBeUndefined();
    });
});

describe("fillShortlist with verdicts in hand", () => {
    const yes: FitVerdict = { fit: true, reason: "" };
    const no: FitVerdict = { fit: false, reason: "no" };
    const even = (id: string): boolean => Number(id.slice(1)) % 2 === 0;
    /** Verdicts in hand on the queue's companies `from` to `to`, by a rule. */
    const inHand = (from: number, to: number, fit: (id: string) => boolean) =>
        new Map(
            Array.from({ length: to - from + 1 }, (_, i) => `c${from + i}`).map(id => [
                id,
                fit(id) ? yes : no,
            ])
        );

    it("asks nobody when the verdicts in hand fill the list", async () => {
        const { judge, rounds } = judgeBy(even);
        const result = await fillShortlist({
            queue: candidates(40),
            wanted: 5,
            judge,
            known: inHand(0, 9, even),
        });
        // The ten a first run asked about (see the fixed ranking's first test), at no cost.
        expect(rounds).toEqual([]);
        expect(result.rounds).toBe(0);
        expect(result.checked).toEqual([]);
        expect(result.known).toEqual(Array.from({ length: 10 }, (_, i) => `c${i}`));
        expect(result.kept).toBe(5);
        expect(result.verdicts.size).toBe(0);
    });

    it("takes the same turns, and keeps as many, as a run that asks about everyone", async () => {
        // Nobody among the first six fits; everyone after them does.
        const late = (id: string): boolean => Number(id.slice(1)) >= 6;
        const everyone = judgeBy(late);
        const asksAll = await fillShortlist({
            queue: candidates(12),
            wanted: 3,
            judge: everyone.judge,
        });
        expect(everyone.rounds.map(r => r.length)).toEqual([6, 6]);

        const { judge, rounds } = judgeBy(late);
        const result = await fillShortlist({
            queue: candidates(12),
            wanted: 3,
            judge,
            known: new Map([
                ["c1", no],
                ["c7", yes],
                ["c8", yes],
            ]),
        });
        // The same two rounds of six turns; the judge hears of those it has no verdict on.
        expect(rounds).toEqual([
            ["c0", "c2", "c3", "c4", "c5"],
            ["c6", "c9", "c10", "c11"],
        ]);
        expect(result.known).toEqual(["c1", "c7", "c8"]);
        expect([...result.known, ...result.checked].sort()).toEqual([...asksAll.checked].sort());
        expect(result.kept).toBe(asksAll.kept);
        expect(result.rounds).toBe(2);
    });

    it("asks about fewer when verdicts in hand have already taken places", async () => {
        const { judge, rounds } = judgeBy(even);
        const result = await fillShortlist({
            queue: candidates(40),
            wanted: 5,
            judge,
            known: new Map([
                ["c0", yes],
                ["c1", no],
                ["c2", yes],
            ]),
        });
        // Their turn came with the first ten: two places are taken, and the seven
        // others of those ten are asked about, not ten more.
        expect(rounds).toEqual([["c3", "c4", "c5", "c6", "c7", "c8", "c9"]]);
        expect(result.known).toEqual(["c0", "c1", "c2"]);
        expect(result.kept).toBe(5);
        // A verdict in hand is the caller's: only what the judge said comes back.
        expect([...result.verdicts.keys()]).toEqual(["c3", "c4", "c5", "c6", "c7", "c8", "c9"]);
    });

    it("leaves a company nobody has judged its turn before the list is full", async () => {
        // The best ranked company is new; the twenty after it are known to fit.
        const { judge, rounds } = judgeBy(() => true);
        const result = await fillShortlist({
            queue: candidates(40),
            wanted: 5,
            judge,
            known: inHand(1, 20, () => true),
        });
        expect(rounds).toEqual([["c0"]]);
        expect(result.checked).toEqual(["c0"]);
        expect(result.known).toEqual(Array.from({ length: 9 }, (_, i) => `c${i + 1}`));
    });

    it("keeps the verdicts in hand it had taken when the judge fails", async () => {
        const result = await fillShortlist({
            queue: candidates(20),
            wanted: 4,
            judge: async () => {
                throw new Error("model down");
            },
            known: new Map([
                ["c0", yes],
                ["c1", no],
            ]),
        });
        expect(result.error).toBeInstanceOf(Error);
        expect(result.known).toEqual(["c0", "c1"]);
        expect(result.checked).toEqual([]);
        expect(result.kept).toBe(1);
        expect(result.rounds).toBe(0);
    });

    it("does not count a verdict in hand as a check", async () => {
        const { judge, rounds } = judgeBy(() => true);
        const result = await fillShortlist({
            queue: candidates(20),
            wanted: 20,
            judge,
            known: inHand(0, 4, () => true),
            maxChecks: 4,
        });
        expect(result.known).toEqual(["c0", "c1", "c2", "c3", "c4"]);
        // Four turns a round, as the budget allows; five of them cost nothing.
        expect(rounds).toEqual([["c5", "c6", "c7"], ["c8"]]);
        expect(result.checked).toHaveLength(4);
    });

    describe("and a learner", () => {
        /** As in the learner's own tests: forty companies of two kinds, only the second fits. */
        function pool() {
            const vectors: number[][] = [];
            const relevance: number[] = [];
            for (let i = 0; i < 40; i++) {
                const second = i >= 20;
                const v = Array.from({ length: 8 }, (_, a) => Math.sin(i * 7 + a * 3) * 0.2);
                v[second ? 1 : 0]! += 1;
                vectors.push(v);
                relevance.push(second ? 0.2 - (i - 20) * 0.001 : 0.3 - i * 0.001);
            }
            return { vectors, relevance, queue: candidates(40) };
        }
        const fits = (id: string): boolean => Number(id.slice(1)) >= 20;
        /** A learner that starts from the verdicts an earlier run kept on these companies. */
        async function startedFrom(ids: readonly string[]) {
            const { vectors, relevance, queue } = pool();
            const learner = await createShortlistLearner({
                vectors,
                relevance,
                earlier: ids.map(id => {
                    const index = Number(id.slice(1));
                    return {
                        vector: vectors[index]!,
                        relevance: relevance[index]!,
                        good: fits(id),
                    };
                }),
            });
            return { learner, queue };
        }
        // An earlier run met five of each kind.
        const MET = [0, 1, 2, 3, 4, 20, 21, 22, 23, 24].map(i => `c${i}`);

        it("takes the very turns of a run that asks about everyone, and asks only about the others", async () => {
            // The same start, and everyone whose turn comes is asked about again.
            const again = await startedFrom(MET);
            const asksAgain = judgeBy(fits);
            const before = await fillShortlist({
                queue: again.queue,
                wanted: 10,
                judge: asksAgain.judge,
                learner: again.learner,
            });
            const metAgain = before.checked.filter(id => MET.includes(id));
            expect(metAgain.length).toBeGreaterThan(0);

            const { learner, queue } = await startedFrom(MET);
            const { judge, rounds } = judgeBy(fits);
            const result = await fillShortlist({
                queue,
                wanted: 10,
                judge,
                learner,
                known: new Map(MET.map(id => [id, fits(id) ? yes : no])),
            });

            // Turn for turn the same companies: those it met before cost nothing,
            // and the judge hears of the others, in the same order.
            expect(result.known).toEqual(metAgain);
            expect(rounds.flat()).toEqual(before.checked.filter(id => !MET.includes(id)));
            expect(result.checked).toEqual(rounds.flat());
            expect(result.kept).toBe(before.kept);
            expect(result.rounds).toBeLessThanOrEqual(before.rounds);
            // The learner was taught the same verdicts, in the same order.
            expect(learner.learnedFrom).toBe(again.learner.learnedFrom);
            expect(learner.predicted()).toEqual(again.learner.predicted());
            // Nobody has two turns.
            const turns = [...result.known, ...result.checked];
            expect(new Set(turns).size).toBe(turns.length);
        });

        it("makes no call when every company that comes up is known", async () => {
            const all = candidates(40).map(c => c.id);
            const { learner, queue } = await startedFrom(all);
            const { judge, rounds } = judgeBy(fits);
            const result = await fillShortlist({
                queue,
                wanted: 10,
                judge,
                learner,
                known: new Map(all.map(id => [id, fits(id) ? yes : no])),
            });
            expect(rounds).toEqual([]);
            expect(result.rounds).toBe(0);
            expect(result.kept).toBeGreaterThanOrEqual(10);
            expect(result.known.filter(fits).length).toBe(result.kept);
            // Taught at its turn, as an answer from the judge would be.
            expect(learner.learnedFrom).toBe(all.length + result.known.length);
            expect(result.learnerQuit).toBeUndefined();
        });

        it("goes on to the end of the list without a call when every known verdict is a no", async () => {
            const all = candidates(40).map(c => c.id);
            const { learner, queue } = await startedFrom(all);
            const { judge, rounds } = judgeBy(fits);
            const result = await fillShortlist({
                queue,
                wanted: 10,
                judge,
                learner,
                known: new Map(all.map(id => [id, no])),
            });
            expect(rounds).toEqual([]);
            expect(result.known).toHaveLength(40);
            expect(result.kept).toBe(0);
            expect(result.learnerQuit).toBeUndefined();
        });
    });
});
