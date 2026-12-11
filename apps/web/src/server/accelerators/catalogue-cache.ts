import { fitInputHash, type CatalogueProgram } from "@launchstack/pipelines/accelerators";
import {
    catalogueVersion,
    listCatalogue,
    listFitInputVersions,
} from "@launchstack/pipelines/accelerators/db";

import { loadProgramDetails } from "./details";

/**
 * The public catalogue and the details map computed from the dossiers: the same for every
 * company, so it can be shared. Nothing per company belongs here. `fitHash` is what a
 * saved fit's `programHash` must equal to be current (`fitInputHash`).
 */
type Cached = {
    catalogue: { program: CatalogueProgram; contentHash: string; fitHash: string }[];
    details: Awaited<ReturnType<typeof loadProgramDetails>>;
};

// Keys are JSON.stringify(version). One saved entry, and at most one rebuild in flight per
// version, so a request only ever joins the rebuild for the version it read.
let entry: { key: string; value: Cached; checked: number } | null = null;
const pending = new Map<string, Promise<Cached>>();
/** Orders the version checks that confirm rebuilds, so an older one cannot replace a newer. */
let checks = 0;

/**
 * Returns the catalogue and details, rebuilding them only when the cheap version check
 * says the data changed. Requests that arrive during a rebuild wait for that same rebuild.
 */
export async function getCatalogue(): Promise<Cached> {
    const key = JSON.stringify(await catalogueVersion());
    if (entry?.key === key) return entry.value;
    let build = pending.get(key);
    if (!build) {
        // A failed rebuild leaves nothing behind, so the next request retries.
        build = rebuild(key).finally(() => pending.delete(key));
        pending.set(key, build);
    }
    return build;
}

async function rebuild(key: string): Promise<Cached> {
    const [programs, details, versions] = await Promise.all([
        listCatalogue(),
        loadProgramDetails(),
        listFitInputVersions(),
    ]);
    const catalogue = programs.map(({ program, contentHash }) => ({
        program,
        contentHash,
        fitHash: fitInputHash(contentHash, versions.get(program.id)),
    }));
    const value = { catalogue, details };
    // An import may have landed while the data was read. Saved data must belong to its key,
    // so it is kept only when the version is unchanged after the read as well as before it;
    // otherwise its waiters still get it, and the next request rebuilds.
    const checked = ++checks;
    if (JSON.stringify(await catalogueVersion()) === key && (!entry || entry.checked < checked)) {
        entry = { key, value, checked };
    }
    return value;
}

export function resetCatalogueCache(): void {
    entry = null;
    pending.clear();
}
