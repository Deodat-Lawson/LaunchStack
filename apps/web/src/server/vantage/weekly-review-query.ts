import { sql } from "drizzle-orm";
import type { Tx } from "~/server/workspace/db-types";
import type { WeeklyReviewQuery } from "./weekly-review-types";

/** Adapt parameterized review SQL to an existing transaction without opening a pool. */
export function createWeeklyReviewQuery(tx: Tx): WeeklyReviewQuery {
    const query: WeeklyReviewQuery = async (text, parameters = []) => {
        const parts = text
            .split(/(\$\d+)/g)
            .map(part =>
                /^\$\d+$/.test(part)
                    ? sql.param(parameters[Number(part.slice(1)) - 1])
                    : sql.raw(part)
            );
        return [...(await tx.execute(sql.join(parts, sql.raw(""))))] as Record<string, unknown>[];
    };
    query.executor = tx;
    return query;
}
