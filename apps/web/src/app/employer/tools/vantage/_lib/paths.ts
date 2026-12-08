/**
 * Where a Vantage screen is, inside the Vantage tab. Vantage is a tab of the
 * workspace now, so its paths are app-relative ("/context?week=…") and the
 * tab's own navigation turns them into a shareable URL. One base so the bar
 * and every link agree.
 */
export const VANTAGE_BASE = "";

/** `vantagePath("")` is the tool's home, "/". */
export function vantagePath(path = ""): string {
    return `${VANTAGE_BASE}${path}` || "/";
}

/** Open the exact accepted report shown in This Week, including historical versions. */
export function weeklyBriefPath(week: string, reportId: string): string {
    const query = new URLSearchParams({ week, report: reportId });
    return vantagePath("/weekly-brief?" + query.toString());
}
