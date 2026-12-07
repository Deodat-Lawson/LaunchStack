import { and, eq, inArray, notInArray } from "drizzle-orm";
import { category } from "@launchstack/store/schema";
import { canonicalFolderRows } from "~/lib/folders/canonical";
import { normalizeFolderPath } from "~/lib/folders/path";
import type { Executor } from "./db-types";

type FolderRow = { id: number; name: string };

/**
 * Match the picker rule. An exact spelling wins over any legacy alias.
 * Rows already resolved by ID participate in the choice without a second lookup.
 */
export async function loadCanonicalFolderRows(
    executor: Executor,
    companyId: bigint,
    paths: readonly string[],
    resolvedRows: readonly FolderRow[] = []
): Promise<FolderRow[]> {
    const wanted = [...new Set(paths.map(path => normalizeFolderPath(path)))];
    if (!wanted.length) return [];
    const columns = { id: category.id, name: category.name };
    const candidates = and(
        eq(category.companyId, companyId),
        resolvedRows.length
            ? notInArray(
                  category.id,
                  resolvedRows.map(row => row.id)
              )
            : undefined
    );
    const otherExact = await executor
        .select(columns)
        .from(category)
        .where(and(candidates, inArray(category.name, wanted)));
    const exact = [...otherExact, ...resolvedRows.filter(row => wanted.includes(row.name))];
    const exactPaths = new Set(exact.map(row => row.name));
    const missing = new Set(wanted.filter(path => !exactPaths.has(path)));
    if (!missing.size) return canonicalFolderRows(exact);

    // Legacy spellings need the same normalization as the browser. Limit the
    // fallback to this workspace and only use it for paths with no exact row.
    const rows = await executor.select(columns).from(category).where(candidates);
    return canonicalFolderRows([
        ...exact,
        ...[...rows, ...resolvedRows].filter(row => missing.has(normalizeFolderPath(row.name))),
    ]);
}
