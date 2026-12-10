import type { WeeklyReviewListDto } from "../api";

type Run = Pick<WeeklyReviewListDto["runs"][number], "id" | "created_at" | "status">;

/**
 * A week's accepted briefs in the order they were written, each with its
 * version number: 1 for the first brief of the week, 2 for the next…
 * (`review_version` counts decisions recorded on one brief, so it cannot tell
 * briefs apart.) This week's History and the Weekly brief's version menu both
 * number briefs this way, so a brief has the same number on both tabs.
 */
export function briefVersions<R extends Run>(runs: readonly R[]) {
    const written = runs
        .filter(run => run.status === "accepted")
        .sort(
            (a, b) =>
                Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id)
        );
    const numbers = new Map(written.map((run, index) => [run.id, index + 1]));
    return { written, numbers, newest: written[written.length - 1] };
}
