/**
 * The Commitments timeline's maths: the window (four weeks around today,
 * widened for anything open), where each dot and bar falls, which weekly
 * briefs are drawn as dashed lines, the Open/Settled split, and where the
 * labels go so none collides. Today is Monday Dec 7, so the window is Nov 20
 * to Dec 18 and every percentage below is days / 28.
 */
import {
    buildTimeline,
    commitmentItem,
    madeOn,
    placeLabels,
    rowLabelSide,
    settledOn,
    timelineWindow,
    xOf,
    type LabelBox,
} from "~/app/employer/tools/vantage/_lib/commitmentTimeline";

import { commitment } from "./factories";

const TODAY = "2026-12-07";
const pct = (n: number) => Number(n.toFixed(2));

describe("timelineWindow", () => {
    it("runs 17 days back and 11 ahead when nothing open is outside that", () => {
        const w = timelineWindow(TODAY, ["2026-12-06", "2026-12-16"]);
        expect(w).toEqual({ start: "2026-11-20", end: "2026-12-18", days: 28 });
        expect(pct(xOf(w, TODAY))).toBe(60.71);
        expect(xOf(w, w.start)).toBe(0);
        expect(xOf(w, w.end)).toBe(100);
    });

    it("widens to keep every open due date two days inside either edge", () => {
        expect(timelineWindow(TODAY, ["2026-12-17"]).end).toBe("2026-12-19");
        expect(timelineWindow(TODAY, ["2027-01-20"])).toMatchObject({
            start: "2026-11-20",
            end: "2027-01-22",
        });
        expect(timelineWindow(TODAY, ["2026-10-01"]).start).toBe("2026-09-29");
    });
});

describe("the days a promise was made and settled", () => {
    it("reads the day it was added, or its due date when that is unreadable", () => {
        expect(madeOn(commitment({ createdAt: "2026-12-01T12:00:00" }))).toBe("2026-12-01");
        expect(madeOn(commitment({ createdAt: "not a date", dueOn: "2026-12-04" }))).toBe(
            "2026-12-04"
        );
    });

    it("puts done and dropped on the day they were marked", () => {
        const done = commitment({
            status: "done",
            dueOn: "2026-12-06",
            resolvedAt: "2026-12-05T16:00:00",
        });
        expect(settledOn(done)).toBe("2026-12-05");
        expect(settledOn({ ...done, status: "dropped" })).toBe("2026-12-05");
    });

    it("puts a miss on its due date, or on the day it was called if that came first", () => {
        const missed = commitment({
            status: "missed",
            dueOn: "2026-12-01",
            resolvedAt: "2026-12-03T09:00:00",
        });
        expect(settledOn(missed)).toBe("2026-12-01");
        expect(settledOn({ ...missed, resolvedAt: "2026-11-28T09:00:00" })).toBe("2026-11-28");
        expect(settledOn({ ...missed, resolvedAt: null })).toBe("2026-12-01");
    });
});

describe("commitmentItem", () => {
    it("calls an open promise late once its due date has passed, and counts days to it", () => {
        const ahead = commitmentItem(commitment({ dueOn: "2026-12-09" }), TODAY);
        expect([ahead.kind, ahead.on, ahead.days]).toEqual(["open", "2026-12-09", 2]);
        const late = commitmentItem(commitment({ dueOn: "2026-12-04" }), TODAY);
        expect([late.kind, late.days]).toEqual(["late", -3]);
        expect(commitmentItem(commitment({ dueOn: TODAY }), TODAY).kind).toBe("open");
    });

    it("runs the bar from the day it was made: to today when late, to the end when settled", () => {
        const made = "2026-12-01T12:00:00";
        expect(
            commitmentItem(commitment({ createdAt: made, dueOn: "2026-12-05" }), TODAY).bar
        ).toEqual({ from: "2026-12-01", to: TODAY });
        expect(
            commitmentItem(commitment({ createdAt: made, dueOn: "2026-12-09" }), TODAY).bar
        ).toEqual({ from: "2026-12-01", to: "2026-12-09" });
        const done = commitment({
            createdAt: made,
            status: "done",
            dueOn: "2026-12-06",
            resolvedAt: "2026-12-04T15:00:00",
        });
        expect(commitmentItem(done, TODAY).bar).toEqual({ from: "2026-12-01", to: "2026-12-04" });
    });

    it("shows a late promise added after its due date as its overrun, and no bar when there is no span", () => {
        const backdated = commitment({ createdAt: "2026-12-06T12:00:00", dueOn: "2026-12-03" });
        expect(commitmentItem(backdated, TODAY).bar).toEqual({ from: "2026-12-03", to: TODAY });
        const sameDay = commitment({ createdAt: "2026-12-09T12:00:00", dueOn: "2026-12-09" });
        expect(commitmentItem(sameDay, TODAY).bar).toBeNull();
    });
});

describe("buildTimeline", () => {
    const commitments = [
        commitment({
            id: "c-calls",
            title: "Interview five teams that stalled at bank connection",
            owner: "Maya",
            dueOn: "2026-12-06",
            test: "Five calls logged as evidence",
            shared: true,
            createdAt: "2026-12-01T12:00:00",
        }),
        commitment({
            id: "c-update",
            title: "Send the November investor update",
            owner: "Maya",
            dueOn: "2026-12-09",
            createdAt: "2026-12-02T12:00:00",
        }),
        commitment({
            id: "c-soc2",
            title: "Draft a SOC 2 readiness checklist",
            owner: "Ravi",
            dueOn: "2026-12-16",
            shared: true,
            createdAt: "2026-12-07T12:00:00",
        }),
        commitment({
            id: "c-beta",
            title: "Ship Slack approvals beta to three pilot teams",
            owner: "Ravi",
            dueOn: "2026-12-05",
            status: "done",
            outcome: "Live for three pilot teams",
            resolvedAt: "2026-12-05T17:00:00",
            createdAt: "2026-12-01T12:00:00",
        }),
        commitment({
            id: "c-dupes",
            title: "Fix duplicate invoices in CSV import",
            owner: "Ravi",
            dueOn: "2026-12-01",
            status: "missed",
            resolvedAt: "2026-12-03T09:00:00",
        }),
        commitment({
            id: "c-pricing",
            title: "Close the pricing-page experiment",
            owner: "Maya",
            dueOn: "2026-11-24",
            status: "dropped",
            resolvedAt: "2026-11-22T09:00:00",
            createdAt: "2026-11-21T12:00:00",
        }),
    ];
    const briefWeeks = ["2026-11-23", "2026-11-30", "2026-12-07"];
    const input = { commitments, briefWeeks, today: TODAY };

    it("puts open promises soonest first and settled ones most recent first, at their days", () => {
        const t = buildTimeline(input);
        expect(t.window).toEqual({ start: "2026-11-20", end: "2026-12-18", days: 28 });
        expect(pct(t.todayX)).toBe(60.71);
        expect(t.open.map(i => [i.key, i.kind, pct(i.x)])).toEqual([
            ["c-calls", "late", 57.14],
            ["c-update", "open", 67.86],
            ["c-soc2", "open", 92.86],
        ]);
        expect(t.settled.map(i => [i.key, i.kind, pct(i.x)])).toEqual([
            ["c-beta", "done", 53.57],
            ["c-dupes", "missed", 39.29],
            ["c-pricing", "dropped", 7.14],
        ]);
        expect(t.counts).toEqual({ open: 3, late: 1 });
        expect(t.earlier).toBe(0);
        expect(t.empty).toBe(false);
    });

    it("draws a dashed line on the Monday of each weekly brief in the window, today's marked", () => {
        const t = buildTimeline({
            ...input,
            briefWeeks: ["2026-12-07", "2026-11-16", "2026-11-23", "2026-11-30", "2026-11-23"],
        });
        expect(t.briefs.map(b => [b.week, pct(b.x), b.today])).toEqual([
            ["2026-11-23", 10.71, false],
            ["2026-11-30", 35.71, false],
            ["2026-12-07", 60.71, true],
        ]);
        expect(buildTimeline({ ...input, briefWeeks: [] }).briefs).toEqual([]);
    });

    it("turns bars into spans across the track, cut at the window's edge", () => {
        const t = buildTimeline(input);
        const late = t.open.find(i => i.key === "c-calls")!;
        expect([pct(late.span!.left), pct(late.span!.width)]).toEqual([39.29, 21.43]);
        // Made on Sep 20, long before the window: the bar starts at its left edge.
        const missed = t.settled.find(i => i.key === "c-dupes")!;
        expect(missed.span!.left).toBe(0);
        expect(pct(missed.span!.width)).toBe(39.29);
        expect(t.open.find(i => i.key === "c-soc2")!.span!.left).toBeCloseTo(t.todayX, 5);
    });

    it("keeps what settled before the window out of view until asked, then widens for it", () => {
        const old = commitment({
            id: "c-old",
            status: "done",
            dueOn: "2026-09-30",
            resolvedAt: "2026-09-29T12:00:00",
        });
        const recent = buildTimeline({ ...input, commitments: [...commitments, old] });
        expect(recent.earlier).toBe(1);
        expect(recent.settled.map(i => i.key)).not.toContain("c-old");
        expect(recent.window.start).toBe("2026-11-20");

        const all = buildTimeline({
            ...input,
            commitments: [...commitments, old],
            showEarlier: true,
        });
        expect(all.earlier).toBe(1);
        expect(all.settled.map(i => i.key)).toContain("c-old");
        expect(all.window.start).toBe("2026-09-27");
        expect(all.settled.every(i => i.x >= 0 && i.x <= 100)).toBe(true);
    });

    it("widens for an open promise due far ahead", () => {
        const t = buildTimeline({ ...input, commitments: [commitment({ dueOn: "2027-02-01" })] });
        expect(t.window.end).toBe("2027-02-03");
        expect(t.open[0]!.x).toBeLessThan(100);
    });

    it("says when there is nothing at all", () => {
        const t = buildTimeline({ ...input, commitments: [] });
        expect(t.empty).toBe(true);
        expect(t.counts).toEqual({ open: 0, late: 0 });
        expect(t.open).toEqual([]);
        expect(t.settled).toEqual([]);
    });
});

describe("placeLabels", () => {
    const label = (x: number, width = 80, weight = 10): LabelBox => ({ x, width, weight });

    it("centres labels that have room", () => {
        expect(placeLabels([label(200), label(500)], 900)).toEqual(["center", "center"]);
    });

    it("sets today and a brief on the same day either side of the line", () => {
        const today = label(400, 36, 1000);
        const brief = label(400, 90, 50);
        expect(placeLabels([today, brief], 900)).toEqual(["before", "after"]);
    });

    it("moves the later of two close labels aside rather than both", () => {
        expect(placeLabels([label(580, 36, 1000), label(616, 90, 50)], 900)).toEqual([
            "center",
            "after",
        ]);
    });

    it("flips a label that would run off either edge", () => {
        expect(placeLabels([label(880)], 900)).toEqual(["before"]);
        expect(placeLabels([label(10)], 900)).toEqual(["after"]);
    });

    it("leaves out the lightest label when nothing else fits", () => {
        const crowded = [label(100, 90, 10), label(110, 90, 50), label(120, 36, 1000)];
        const places = placeLabels(crowded, 300);
        expect(places[2]).not.toBe("hidden");
        expect(places.filter(p => p === "hidden")).toHaveLength(1);
        expect(places[0]).toBe("hidden");
    });

    it("centres everything before the track is measured", () => {
        expect(placeLabels([label(10), label(12)], 0)).toEqual(["center", "center"]);
    });
});

describe("rowLabelSide", () => {
    const row = { left: 300, right: 300, width: 120, trackWidth: 900 };

    it("keeps the preferred side when the label fits there", () => {
        expect(rowLabelSide({ ...row, prefer: "after" })).toBe("after");
        expect(rowLabelSide({ ...row, prefer: "before" })).toBe("before");
    });

    it("flips near an edge", () => {
        expect(rowLabelSide({ ...row, left: 850, right: 850, prefer: "after" })).toBe("before");
        expect(rowLabelSide({ ...row, left: 60, right: 60, prefer: "before" })).toBe("after");
    });

    it("judges by the bar's ends, not only the dot", () => {
        // A bar from 200 to 820: no room after it, room before it.
        expect(rowLabelSide({ ...row, left: 200, right: 820, prefer: "after" })).toBe("before");
    });

    it("takes the roomier side when neither fits, and the preferred one before measuring", () => {
        expect(rowLabelSide({ ...row, width: 700, left: 250, right: 250, prefer: "before" })).toBe(
            "after"
        );
        expect(rowLabelSide({ ...row, trackWidth: 0, prefer: "before" })).toBe("before");
    });
});
