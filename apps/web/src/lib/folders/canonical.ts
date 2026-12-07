import { compareFolderPaths, normalizeFolderPath } from "./path";

/** For each normalized path, prefer exact spelling, then the lowest ID in that group. */
export function canonicalFolderRows<T extends { id: number | string; name: string }>(
    rows: readonly T[]
): T[] {
    const byPath = new Map<string, T>();
    for (const row of rows) {
        const path = normalizeFolderPath(row.name);
        const previous = byPath.get(path);
        const exact = row.name === path;
        const previousExact = previous?.name === path;
        if (
            !previous ||
            (exact && !previousExact) ||
            (exact === previousExact && BigInt(row.id) < BigInt(previous.id))
        )
            byPath.set(path, row);
    }
    return [...byPath.values()].sort(
        (a, b) =>
            compareFolderPaths(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    );
}
