/**
 * Evidence as a log: the kind filter's counts, the search, and how pieces
 * fall into weeks (Monday to Sunday) and days, newest first.
 */
import type { EvidenceDto } from "~/app/employer/tools/vantage/api";
import {
    kindCounts,
    matchesEvidence,
    weekLog,
} from "~/app/employer/tools/vantage/_lib/evidenceLog";
import { daysBetween, mondayOf, weekdayOf } from "~/app/employer/tools/vantage/_lib/isoWeeks";

function ev(over: Partial<EvidenceDto> = {}): EvidenceDto {
    return {
        id: "e1",
        kind: "note",
        title: "A note",
        body: "",
        source: null,
        sourceUrl: null,
        observedAt: "2026-12-05",
        visibility: "private",
        tags: [],
        createdAt: "2026-12-05T09:00:00.000Z",
        ...over,
    };
}

describe("the kind filter", () => {
    it("counts only the kinds on file, in a fixed order", () => {
        const items = [
            ev({ id: "a", kind: "note" }),
            ev({ id: "b", kind: "interview" }),
            ev({ id: "c", kind: "note" }),
            ev({ id: "d", kind: "claim" }),
        ];
        expect(kindCounts(items)).toEqual([
            { kind: "interview", count: 1 },
            { kind: "note", count: 2 },
            { kind: "claim", count: 1 },
        ]);
        expect(kindCounts([])).toEqual([]);
    });
});

describe("the search", () => {
    const northwind = ev({
        kind: "interview",
        title: "Northwind: approvals sit in email",
        body: "Asked twice about NetSuite.",
        source: "Call with Dana Ortiz",
    });

    it("finds the query in the title, text or source, in any case", () => {
        expect(matchesEvidence(northwind, "all", "")).toBe(true);
        expect(matchesEvidence(northwind, "all", "  ")).toBe(true);
        expect(matchesEvidence(northwind, "interview", "netsuite")).toBe(true);
        expect(matchesEvidence(northwind, "all", "APPROVALS SIT")).toBe(true);
        expect(matchesEvidence(northwind, "all", "dana ortiz")).toBe(true);
        expect(matchesEvidence(northwind, "all", "stripe")).toBe(false);
    });

    it("keeps to the kind chosen", () => {
        expect(matchesEvidence(northwind, "note", "")).toBe(false);
        expect(matchesEvidence(ev({ source: null }), "note", "a note")).toBe(true);
    });
});

describe("weekLog", () => {
    it("groups by the week the piece is about, newest week, day and addition first", () => {
        const items = [
            ev({ id: "mon", observedAt: "2026-11-30", createdAt: "2026-11-30T09:00:00.000Z" }),
            ev({ id: "sun", observedAt: "2026-12-06", createdAt: "2026-12-06T09:00:00.000Z" }),
            ev({ id: "thu-a", observedAt: "2026-12-03", createdAt: "2026-12-03T09:00:00.000Z" }),
            ev({ id: "thu-b", observedAt: "2026-12-03", createdAt: "2026-12-03T15:00:00.000Z" }),
            ev({ id: "next", observedAt: "2026-12-08", createdAt: "2026-12-08T09:00:00.000Z" }),
            ev({ id: "old", observedAt: "2026-11-20", createdAt: "2026-11-21T09:00:00.000Z" }),
        ];
        const log = weekLog(items);
        expect(log.map(w => [w.start, w.end, w.count])).toEqual([
            ["2026-12-07", "2026-12-13", 1],
            ["2026-11-30", "2026-12-06", 4],
            ["2026-11-16", "2026-11-22", 1],
        ]);
        expect(log[1]!.days.map(d => [d.day, d.items.map(e => e.id)])).toEqual([
            ["2026-12-06", ["sun"]],
            ["2026-12-03", ["thu-b", "thu-a"]],
            ["2026-11-30", ["mon"]],
        ]);
    });

    it("reads the day from a full timestamp, and is empty for nothing", () => {
        const log = weekLog([ev({ observedAt: "2026-12-05T23:30:00.000Z" })]);
        expect(log[0]!.days[0]!.day).toBe("2026-12-05");
        expect(weekLog([])).toEqual([]);
    });
});

describe("ISO weeks", () => {
    it("finds the Monday of any day, Sunday included", () => {
        expect(mondayOf("2026-12-07")).toBe("2026-12-07");
        expect(mondayOf("2026-12-10")).toBe("2026-12-07");
        expect(mondayOf("2026-12-13")).toBe("2026-12-07");
        expect(mondayOf("2027-01-01")).toBe("2026-12-28");
    });

    it("counts whole days either way and names the weekday in the reader's language", () => {
        expect(daysBetween("2026-11-30", "2026-12-07")).toBe(7);
        expect(daysBetween("2026-12-07", "2026-11-30")).toBe(-7);
        expect(weekdayOf("2026-12-07", "en-US")).toBe("Mon");
        expect(weekdayOf("2026-12-07", "zh-CN")).toBe("周一");
    });
});
