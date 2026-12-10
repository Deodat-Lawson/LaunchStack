import type { CatalogueProgram } from "@launchstack/pipelines/accelerators";
import { catalogueVersion, listCatalogue } from "@launchstack/pipelines/accelerators/db";

import { loadProgramDetails } from "./details";

/**
 * The public catalogue and the details map computed from the dossiers: the same for every
 * company, so it can be shared. Nothing per company belongs here.
 */
type Cached = {
    catalogue: { program: CatalogueProgram; contentHash: string }[];
    details: Awaited<ReturnType<typeof loadProgramDetails>>;
};

// One saved entry, and at most one rebuild in flight. `key` is JSON.stringify(version).
let entry: { key: string; value: Cached } | null = null;
let pending: { key: string; promise: Promise<Cached> } | null = null;

/**
 * Returns the catalogue and details, rebuilding them only when the cheap version check
 * says the data changed. Requests that arrive during a rebuild wait for that same rebuild.
 * The version is read before the data, so saved data is never older than its key.
 */
export async function getCatalogue(): Promise<Cached> {
    const key = JSON.stringify(await catalogueVersion());
    if (entry?.key === key) return entry.value;
    if (pending?.key === key) return pending.promise;
    const build = {
        key,
        promise: Promise.all([listCatalogue(), loadProgramDetails()]).then(
            ([catalogue, details]) => ({ catalogue, details })
        ),
    };
    pending = build;
    try {
        const value = await build.promise;
        // Only the newest rebuild may save its result.
        if (pending === build) entry = { key, value };
        return value;
    } finally {
        // A failed rebuild leaves nothing behind, so the next request retries.
        if (pending === build) pending = null;
    }
}

export function resetCatalogueCache(): void {
    entry = null;
    pending = null;
}
