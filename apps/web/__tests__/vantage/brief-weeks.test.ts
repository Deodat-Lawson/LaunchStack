/**
 * Which weekly briefs the capture screens mark: one per week, the newest
 * accepted run of it, oldest week first; nothing while briefs are off.
 */
import type { WeeklyReviewListDto } from "~/app/employer/tools/vantage/api";
import {
    acceptedBriefRuns,
    acceptedBriefWeeks,
} from "~/app/employer/tools/vantage/_lib/briefWeeks";

type Run = WeeklyReviewListDto["runs"][number];

function run(over: Partial<Run> = {}): Run {
    return {
        id: "run-1",
        week_start: "2026-11-30",
        status: "accepted",
        review_version: 1,
        created_at: "2026-11-30T08:00:00.000Z",
        failureRecord: null,
        ...over,
    };
}

const list = (runs: Run[], enabled = true): WeeklyReviewListDto => ({
    enabled,
    activeId: null,
    runs,
});

describe("acceptedBriefRuns", () => {
    it("keeps the newest accepted run of each week, oldest week first", () => {
        const runs = [
            run({
                id: "run-dec7",
                week_start: "2026-12-07",
                created_at: "2026-12-07T08:00:00.000Z",
            }),
            run({ id: "run-nov30-a", created_at: "2026-11-30T08:00:00.000Z" }),
            run({ id: "run-nov30-b", created_at: "2026-12-01T08:00:00.000Z" }),
            run({ id: "run-nov23", week_start: "2026-11-23T00:00:00.000Z" }),
        ];
        expect(acceptedBriefRuns(list(runs))).toEqual([
            { week: "2026-11-23", id: "run-nov23", createdAt: "2026-11-30T08:00:00.000Z" },
            { week: "2026-11-30", id: "run-nov30-b", createdAt: "2026-12-01T08:00:00.000Z" },
            { week: "2026-12-07", id: "run-dec7", createdAt: "2026-12-07T08:00:00.000Z" },
        ]);
        expect(acceptedBriefWeeks(list(runs))).toEqual(["2026-11-23", "2026-11-30", "2026-12-07"]);
    });

    it("leaves out a brief still being written, or one that failed", () => {
        const runs = [
            run({ id: "run-writing", status: "generating" }),
            run({ id: "run-failed", week_start: "2026-12-07", status: "failed" }),
        ];
        expect(acceptedBriefRuns(list(runs))).toEqual([]);
    });

    it("marks nothing while weekly briefs are off or the list is not read yet", () => {
        expect(acceptedBriefRuns(list([run()], false))).toEqual([]);
        expect(acceptedBriefRuns(null)).toEqual([]);
        expect(acceptedBriefRuns(undefined)).toEqual([]);
    });
});
