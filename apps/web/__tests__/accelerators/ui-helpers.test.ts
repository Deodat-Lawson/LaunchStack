import type { ProgramFit } from "@launchstack/pipelines/accelerators/fit";
import { groupByDate } from "~/app/employer/tools/accelerators/_components/DeadlineTimeline";
import {
    calendarUid,
    googleCalendarHref,
    icsCalendar,
} from "~/app/employer/tools/accelerators/_lib/calendar";
import type { ProgramDetails } from "~/app/employer/tools/accelerators/_lib/details";
import {
    cashFigure,
    closesFigure,
    equityFigure,
    shortPlace,
} from "~/app/employer/tools/accelerators/_lib/facts";
import { fitHighlights } from "~/app/employer/tools/accelerators/_lib/fit-summary";
import {
    COMPARE_LIMIT,
    readCompare,
    updateCompareParams,
} from "~/app/employer/tools/accelerators/_lib/list";
import { applicationDeadline } from "~/app/employer/tools/accelerators/_lib/vision-filters";

jest.mock("@launchstack/pipelines/accelerators/db", () => ({}));
jest.mock("next/image", () => ({ __esModule: true, default: () => null }));

const published = <T>(value: T) => ({ state: "available" as const, value });
const missing = { state: "not_found" as const, value: null };

/** Only the slots these helpers read; the rest of a dossier does not matter here. */
function details({
    cash,
    equity,
    location,
    rolling = false,
}: {
    cash?: string[];
    equity?: string[];
    location?: string;
    rolling?: boolean;
}): ProgramDetails {
    return {
        deal: {
            cash: cash ? published(cash) : missing,
            equity: equity ? published(equity) : missing,
        },
        identity: { location: location ? published(location) : missing },
        batches: {
            cycles: rolling ? [{ announcedDeadline: published({ rolling: true }) }] : [],
        },
    } as unknown as ProgramDetails;
}

describe("cashFigure", () => {
    it("states one published amount", () => {
        expect(cashFigure(details({ cash: ["USD 220000", "USD 220000"] }))).toEqual({
            kind: "amount",
            currency: "USD",
            amount: 220_000,
            upTo: false,
        });
        expect(cashFigure(details({ cash: ["up to GBP 62500"] }))).toMatchObject({
            kind: "amount",
            upTo: true,
        });
    });

    it("never turns several amounts into a range or a total", () => {
        // Y Combinator: two SAFEs that add up to $500K, not "$125K–$375K".
        expect(
            cashFigure(
                details({
                    cash: ["USD 125000", "uncapped SAFE with a Most Favored Nation USD 375000"],
                })
            )
        ).toEqual({ kind: "several", count: 2 });
        expect(cashFigure(details({ cash: ["EUR 20000", "USD 100000"] }))).toEqual({
            kind: "several",
            count: 2,
        });
    });

    it("ignores unreadable amounts beside a readable one", () => {
        expect(cashFigure(details({ cash: ["USD 50000", "EUR 50"] }))).toMatchObject({
            kind: "amount",
            amount: 50_000,
        });
    });

    it("withholds amounts too small to be read as money", () => {
        expect(cashFigure(details({ cash: ["EUR 50", "INR 10"] }))).toEqual({ kind: "unclear" });
        expect(cashFigure(details({ cash: ["A stipend, see the FAQ"] }))).toEqual({
            kind: "unclear",
        });
    });

    it("is unknown when nothing is published", () => {
        expect(cashFigure(details({}))).toBeNull();
        expect(cashFigure(undefined)).toBeNull();
    });
});

describe("equityFigure", () => {
    it("reads percentages as a range", () => {
        expect(equityFigure(details({ equity: ["7%", "5 %"] }))).toEqual({
            kind: "percent",
            min: 5,
            max: 7,
        });
    });

    it("keeps wording that is not a percentage", () => {
        expect(equityFigure(details({ equity: ["Negotiated per company"] }))).toEqual({
            kind: "raw",
            text: "Negotiated per company",
        });
    });

    it("is unknown when nothing is published", () => {
        expect(equityFigure(details({}))).toBeNull();
    });
});

describe("closesFigure and shortPlace", () => {
    it("prefers a dated deadline, then rolling intake", () => {
        expect(closesFigure(details({ rolling: true }), "2026-12-21")).toEqual({
            kind: "date",
            date: "2026-12-21",
        });
        expect(closesFigure(details({ rolling: true }), null)).toEqual({ kind: "rolling" });
        expect(closesFigure(details({}), null)).toBeNull();
    });

    it("shortens a location to the place", () => {
        expect(shortPlace(details({ location: "Cambridge, MA (MIT campus)" }))).toBe(
            "Cambridge, MA"
        );
        expect(shortPlace(details({ location: "Nairobi; remote" }))).toBe("Nairobi");
        expect(shortPlace(details({ location: " (online)" }))).toBeNull();
        expect(shortPlace(details({}))).toBeNull();
    });
});

describe("fitHighlights", () => {
    function fit(scores: Partial<Record<string, number | null>>): ProgramFit {
        const keys = [
            "sector",
            "stage",
            "businessModel",
            "portfolio",
            "deal",
            "operations",
            "value",
        ];
        return {
            dimensions: Object.fromEntries(
                keys.map(key => {
                    const score = scores[key];
                    return [
                        key,
                        score === undefined
                            ? { applicable: false, score: null, note: "" }
                            : { applicable: true, score, note: `${key} note` },
                    ];
                })
            ),
        } as unknown as ProgramFit;
    }

    it("names the strongest and the weakest graded areas", () => {
        expect(fitHighlights(fit({ sector: 100, stage: 50, operations: 75 }))).toEqual({
            strongest: { key: "sector", score: 100, note: "sector note" },
            weakest: { key: "stage", score: 50, note: "stage note" },
        });
    });

    it("breaks ties towards the area that weighs more", () => {
        const { strongest, weakest } = fitHighlights(
            fit({ operations: 90, sector: 90, value: 40, deal: 40 })
        );
        expect(strongest?.key).toBe("sector");
        expect(weakest?.key).toBe("deal");
    });

    it("has nothing holding it back when every area scored the same", () => {
        expect(fitHighlights(fit({ sector: 80, stage: 80 })).weakest).toBeNull();
    });

    it("ignores areas that were not graded", () => {
        expect(fitHighlights(fit({ sector: null }))).toEqual({ strongest: null, weakest: null });
        expect(fitHighlights(fit({}))).toEqual({ strongest: null, weakest: null });
    });
});

describe("calendar", () => {
    it("gives a deadline or task the same id on every page, without its date", () => {
        expect(calendarUid.deadline("the-engine")).toBe("deadline-the-engine");
        expect(calendarUid.deadline("the-engine", "cycle-2027")).toBe(
            "deadline-the-engine-cycle-2027"
        );
        expect(calendarUid.task("task-6")).toBe("task-task-6");
    });

    const stamp = new Date("2026-12-08T10:30:00Z");

    it("writes all-day events that end the next day, with CRLF lines", () => {
        const ics = icsCalendar(
            [
                {
                    uid: "deadline-the-engine",
                    title: "The Engine: applications close",
                    date: "2026-12-31",
                },
            ],
            stamp
        );
        expect(ics).toContain("DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101\r\n");
        expect(ics).toContain("DTSTAMP:20261208T103000Z");
        expect(ics).toContain("UID:deadline-the-engine@accelerators.launchstack");
        expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
        expect(ics.replace(/\r\n/g, "")).not.toMatch(/\n/);
    });

    it("escapes text and folds long lines", () => {
        const title = `Prepare metrics, retention; churn\\cohorts ${"x".repeat(80)}`;
        const ics = icsCalendar([{ uid: "task-1", title, date: "2026-12-09" }], stamp);
        expect(ics).toContain("SUMMARY:Prepare metrics\\, retention\\; churn\\\\cohorts");
        for (const line of ics.split("\r\n")) expect(line.length).toBeLessThanOrEqual(75);
        expect(ics).toContain("\r\n x");
    });

    it("folds by bytes without splitting a character", () => {
        const title = "准备合伙人面试所需的指标和留存数据".repeat(4);
        const ics = icsCalendar([{ uid: "task-zh", title, date: "2026-12-09" }], stamp);
        const bytes = new TextEncoder();
        for (const line of ics.split("\r\n"))
            expect(bytes.encode(line).length).toBeLessThanOrEqual(75);
        const summary = ics.slice(ics.indexOf("SUMMARY:"), ics.indexOf("\r\nTRANSP"));
        expect(summary.replace(/\r\n /g, "")).toBe(`SUMMARY:${title}`);
    });

    it("fills in Google Calendar's add-event page", () => {
        const href = new URL(
            googleCalendarHref({
                uid: "deadline-yc",
                title: "Y Combinator: applications close",
                date: "2027-02-28",
                url: "https://example.test/apply",
            })
        );
        expect(href.origin + href.pathname).toBe("https://calendar.google.com/calendar/render");
        expect(href.searchParams.get("action")).toBe("TEMPLATE");
        expect(href.searchParams.get("dates")).toBe("20270228/20270301");
        expect(href.searchParams.get("details")).toBe("https://example.test/apply");
    });
});

describe("applicationDeadline", () => {
    const program = { id: "antler" } as Parameters<typeof applicationDeadline>[1];
    const cycles = {
        antler: {
            batches: {
                cycles: [
                    { id: "spring", announcedDeadline: published({ dateOnly: "2026-12-20" }) },
                    { id: "autumn", announcedDeadline: published({ dateOnly: "2027-04-01" }) },
                    { id: "unknown", announcedDeadline: missing },
                ],
            },
        },
    } as unknown as Parameters<typeof applicationDeadline>[2];
    const application = (patch: object) => ({
        programId: "antler",
        cycleId: null,
        plannedDeadline: null,
        plannedDeadlineOn: null,
        ...patch,
    });

    it("prefers the date the user planned", () => {
        expect(
            applicationDeadline(
                application({ plannedDeadlineOn: "2026-12-18", cycleId: "spring" }),
                program,
                cycles,
                "2026-12-10"
            )
        ).toBe("2026-12-18");
    });

    it("uses the chosen cycle's deadline, or none when it publishes none", () => {
        expect(
            applicationDeadline(application({ cycleId: "autumn" }), program, cycles, "2026-12-10")
        ).toBe("2027-04-01");
        expect(
            applicationDeadline(application({ cycleId: "unknown" }), program, cycles, "2026-12-10")
        ).toBeNull();
    });

    it("falls back to the Program's next deadline from today", () => {
        expect(applicationDeadline(application({}), program, cycles, "2026-12-10")).toBe(
            "2026-12-20"
        );
        expect(applicationDeadline(application({}), program, cycles, "2026-12-21")).toBe(
            "2027-04-01"
        );
    });
});

describe("compare picks", () => {
    it("reads distinct ids, at most the limit", () => {
        const params = new URLSearchParams("compare=a,b,a,,c,d,e");
        expect(readCompare(params)).toEqual(["a", "b", "c", "d"].slice(0, COMPARE_LIMIT));
    });

    it("writes the picks and drops the param when none are left", () => {
        const base = new URLSearchParams("q=climate");
        const picked = updateCompareParams(base, ["x", "y"]);
        expect(picked.toString()).toBe("q=climate&compare=x%2Cy");
        expect(updateCompareParams(picked, []).toString()).toBe("q=climate");
        expect(base.has("compare")).toBe(false);
    });
});

describe("groupByDate", () => {
    it("shares a marker between dates too close to draw apart", () => {
        const items = [
            { key: "c", date: "2026-12-12" },
            { key: "a", date: "2026-12-09" },
            { key: "b", date: "2026-12-10" },
            { key: "d", date: "2026-12-14" },
            { key: "e", date: "2027-01-20" },
        ];
        expect(groupByDate(items, 5).map(group => group.map(item => item.key))).toEqual([
            ["a", "b", "c"],
            ["d"],
            ["e"],
        ]);
    });

    it("measures each group from its first date, not its last", () => {
        const items = ["2026-12-01", "2026-12-04", "2026-12-07", "2026-12-10"].map(date => ({
            date,
        }));
        expect(groupByDate(items, 5).map(group => group.length)).toEqual([2, 2]);
    });
});
