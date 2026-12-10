/**
 * Metrics as lines with the weekly briefs on them: which number a week
 * shows, the axis every chart shares, where a brief's mark lands, and the
 * chart's geometry (gridlines on a nice step, a broken line where a week has
 * no number, a second source as a hollow point, room for the brief labels).
 */
import type { MetricObservationDto } from "~/app/employer/tools/vantage/api";
import {
    CHART_HEIGHT,
    chartGeometry,
    niceStep,
    textWidth,
    weeksThatFit,
} from "~/app/employer/tools/vantage/_components/metrics/chartGeometry";
import {
    MAX_WEEKS,
    axisPosition,
    briefMarks,
    metricHeadline,
    metricLine,
    onAxis,
    weekAxis,
    weeklyNumbers,
} from "~/app/employer/tools/vantage/_lib/metricsChart";

let seq = 0;
function obs(over: Partial<MetricObservationDto> = {}): MetricObservationDto {
    seq += 1;
    const periodStart = over.periodStart ?? "2026-11-30";
    return {
        id: `ob${seq}`,
        metricId: "signups",
        metricKey: "signups",
        metricName: "Signups",
        value: 100,
        periodStart,
        periodEnd: over.periodEnd ?? addDays(periodStart, 6),
        source: "PostHog",
        note: null,
        // One moment for all, so numbers that tie keep the order given, as the API's do.
        createdAt: "2026-12-07T09:00:00.000Z",
        ...over,
    };
}

function addDays(iso: string, n: number): string {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

/** The gridline values a chart of these numbers draws. */
const gridOf = (values: number[], alt?: number) =>
    chartGeometry({
        width: 600,
        values,
        alts: alt === undefined ? [] : [{ index: values.length - 1, value: alt }],
        xLabels: values.map(String),
    }).ticks.map(t => t.value);

describe("weekly numbers", () => {
    it("puts a number in the week its period starts, newest week first", () => {
        const rows = [
            obs({ periodStart: "2026-11-23", value: 126 }),
            obs({ periodStart: "2026-12-02", value: 162 }),
            obs({ periodStart: "2026-11-16", value: 131 }),
            obs({ metricId: "other", periodStart: "2026-11-30", value: 1 }),
        ];
        const numbers = weeklyNumbers("signups", rows);
        expect(numbers.map(n => [n.weekStart, n.observation.value])).toEqual([
            ["2026-11-30", 162],
            ["2026-11-23", 126],
            ["2026-11-16", 131],
        ]);
        expect(numbers.every(n => n.other === null)).toBe(true);
    });

    it("shows the newest of two numbers for a week and keeps a different one beside it", () => {
        const stripe = obs({ value: 162, source: "Stripe" });
        const posthog = obs({ value: 149, source: "PostHog" });
        const same = obs({ value: 162, source: "Mixpanel" });
        const numbers = weeklyNumbers("signups", [stripe, same, posthog]);
        expect(numbers).toHaveLength(1);
        expect(numbers[0]!.observation).toBe(stripe);
        expect(numbers[0]!.other).toBe(posthog);
        expect(weeklyNumbers("signups", [stripe, same])[0]!.other).toBeNull();
    });

    it("reads the change on the week before as a fraction, or not at all after a zero", () => {
        const up = weeklyNumbers("signups", [
            obs({ periodStart: "2026-11-23", value: 126 }),
            obs({ periodStart: "2026-11-30", value: 162 }),
        ]);
        const h = metricHeadline(up)!;
        expect(h.latest.observation.value).toBe(162);
        expect(h.previous?.observation.value).toBe(126);
        expect(h.delta).toBe(36);
        expect(Math.round(h.pct! * 100)).toBe(29);
        const fromZero = metricHeadline(
            weeklyNumbers("signups", [
                obs({ periodStart: "2026-11-23", value: 0 }),
                obs({ periodStart: "2026-11-30", value: 4 }),
            ])
        )!;
        expect(fromZero.pct).toBeNull();
        expect(fromZero.delta).toBe(4);
        const single = metricHeadline(weeklyNumbers("signups", [obs()]))!;
        expect([single.previous, single.delta, single.pct]).toEqual([null, null, null]);
        expect(metricHeadline([])).toBeNull();
    });
});

describe("the shared axis", () => {
    it("ends at the latest week anything was recorded for, eight weeks at most", () => {
        const rows = Array.from({ length: 12 }, (_, i) =>
            obs({ periodStart: addDays("2026-09-07", 7 * i), value: i })
        );
        const weeks = weekAxis(rows);
        expect(weeks).toHaveLength(MAX_WEEKS);
        expect(weeks[7]).toBe("2026-11-23");
        expect(weeks[0]).toBe("2026-10-05");
        expect(weekAxis(rows, 3)).toEqual(["2026-11-09", "2026-11-16", "2026-11-23"]);
        expect(weekAxis([obs({ periodStart: "2026-12-02" })])).toEqual(["2026-11-30"]);
        expect(weekAxis([])).toEqual([]);
    });

    it("leaves a gap where a metric has no number and lines up a second source", () => {
        const weeks = ["2026-11-16", "2026-11-23", "2026-11-30"];
        const line = metricLine(
            weeklyNumbers("signups", [
                obs({ periodStart: "2026-11-16", value: 131 }),
                obs({ periodStart: "2026-11-30", value: 162 }),
                obs({ periodStart: "2026-11-30", value: 149 }),
            ]),
            weeks
        );
        expect(line.values).toEqual([131, null, 162]);
        expect(line.alts).toEqual([{ index: 2, value: 149 }]);
    });

    it("measures a day in weeks from the first Monday", () => {
        const weeks = ["2026-11-16", "2026-11-23", "2026-11-30"];
        expect(axisPosition(weeks, "2026-11-23")).toBe(1);
        expect(axisPosition(weeks, "2026-12-01")).toBeCloseTo(2 + 1 / 7, 10);
        expect(onAxis(weeks, "2026-12-06")).toBe(true);
        expect(onAxis(weeks, "2026-12-07")).toBe(false);
        expect(onAxis(weeks, "2026-11-15")).toBe(false);
        expect(Number.isNaN(axisPosition([], "2026-11-23"))).toBe(true);
    });
});

describe("the weekly briefs on the lines", () => {
    const weeks = ["2026-11-16", "2026-11-23", "2026-11-30"];

    it("marks each brief on its week's Monday, once, when that week is on the axis", () => {
        expect(
            briefMarks(weeks, [
                "2026-11-30",
                "2026-11-09",
                "2026-11-23",
                "2026-11-30",
                "2026-12-07",
            ])
        ).toEqual([
            { week: "2026-11-23", position: 1 },
            { week: "2026-11-30", position: 2 },
        ]);
        expect(briefMarks([], ["2026-11-30"])).toEqual([]);
        expect(briefMarks(weeks, [])).toEqual([]);
    });
});

describe("chart gridlines", () => {
    it("covers every number, a second source's included, on a nice step", () => {
        expect(gridOf([118, 131, 126, 162], 149)).toEqual([100, 120, 140, 160, 180]);
        expect(gridOf([41, 44, 39, 38])).toEqual([38, 40, 42, 44]);
        expect(gridOf([212, 220, 231, 236])).toEqual([210, 220, 230, 240]);
        expect(gridOf([27, 28, 30, 31])).toEqual([27, 28, 29, 30, 31]);
        expect(gridOf([9800, 10150, 10900, 11240])).toEqual([9500, 10000, 10500, 11000, 11500]);
    });

    it("steps on 1, 2, 2.5 and 5 with at most four intervals", () => {
        expect(niceStep(4)).toBe(1);
        expect(niceStep(6)).toBe(2);
        expect(niceStep(10)).toBe(2.5);
        expect(niceStep(18)).toBe(5);
        expect(niceStep(0.3)).toBe(0.1);
    });

    it("keeps whole-number metrics on whole gridlines, and a flat line gets a band", () => {
        const g = chartGeometry({ width: 600, values: [3, 3], xLabels: ["a", "b"], integer: true });
        expect(g.ticks.map(t => t.value)).toEqual([3, 4]);
        expect(g.ticks[0]!.base).toBe(true);
    });
});

describe("chart geometry", () => {
    it("breaks the line where a week has no number and rings the latest dot", () => {
        const g = chartGeometry({
            width: 600,
            values: [10, null, 12, 14],
            xLabels: ["a", "b", "c", "d"],
        });
        expect(g.runs.map(r => r.length)).toEqual([1, 2]);
        expect(g.points.map(p => p.last)).toEqual([false, false, true]);
        expect(g.xLabels).toHaveLength(4);
        expect(g.height).toBe(CHART_HEIGHT);
    });

    it("draws a second source as a hollow point with a dashed gap from the week's own dot", () => {
        const g = chartGeometry({
            width: 600,
            values: [118, 131, 126, 162],
            alts: [{ index: 3, value: 149 }],
            xLabels: ["a", "b", "c", "d"],
        });
        const own = g.points.find(p => p.index === 3)!;
        const alt = g.alts[0]!;
        expect(alt.x).toBe(own.x);
        expect(alt.y).toBeGreaterThan(own.y);
        expect(alt.gap).toEqual([own.y + 4, alt.y - 4]);
    });

    it("leaves room for the brief labels only when there are briefs", () => {
        const plain = chartGeometry({ width: 600, values: [1, 2], xLabels: ["a", "b"] });
        const marked = chartGeometry({
            width: 600,
            values: [1, 2],
            xLabels: ["a", "b"],
            marks: [{ position: 1, label: "brief" }],
        });
        expect(marked.top).toBeGreaterThan(plain.top);
    });

    it("puts a brief on its Monday, between the weeks, and never lets two labels overlap", () => {
        const g = chartGeometry({
            width: 600,
            values: [1, 2, 3, 4],
            xLabels: ["a", "b", "c", "d"],
            marks: [
                { position: 2, label: "brief" },
                { position: 3, label: "brief" },
            ],
        });
        const [, , x2, x3] = g.xLabels.map(l => l.x);
        const [first, second] = g.marks;
        expect(first!.x).toBeCloseTo(x2!, 5);
        expect(second!.x).toBeCloseTo(x3!, 5);
        expect(first!.labelX).not.toBeNull();
        expect(second!.labelX).not.toBeNull();
        expect(second!.labelX!).toBeGreaterThanOrEqual(first!.labelX! + textWidth("brief") + 6);

        const crowded = chartGeometry({
            width: 600,
            values: [1, 2],
            xLabels: ["a", "b"],
            marks: [
                { position: 0.5, label: "brief" },
                { position: 0.52, label: "brief" },
                { position: 0.54, label: "brief" },
            ],
        });
        expect(crowded.marks.filter(m => m.labelX === null).length).toBeGreaterThan(0);
    });

    it("shows fewer weeks on a narrow chart, never fewer than two", () => {
        expect(weeksThatFit(600, 8)).toBe(8);
        expect(weeksThatFit(320, 8)).toBe(4);
        expect(weeksThatFit(120, 8)).toBe(2);
        expect(weeksThatFit(600, 4)).toBe(4);
    });
});
