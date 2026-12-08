/**
 * Folder mutations over the path model (see `~/lib/folders/path`).
 *
 * A folder exists when a `category` row carries its path or a document lives
 * in it. Renaming, moving and deleting are prefix rewrites over the folder,
 * document and mindmap-draft tables in one transaction, so a folder and
 * everything beneath it move together and a deleted folder cannot come back
 * from what was inside it — it is re-homed first. A draft's access is its
 * folder's (ADR-014), so a draft left behind under a dead path would be one
 * nobody restricts.
 */

import { folderSettings, mindmaps } from "~/server/db/schema";
import { scopeAllowsCategory, type DocumentScope } from "~/lib/authz/scope-types";
import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { category, document } from "@launchstack/store/schema";

import type { Copy } from "~/i18n/copy";
import { englishCopy } from "~/i18n/translate";
import { db } from "~/server/db";
import { lockVantageSourceFences } from "~/server/vantage/weekly-review-source-fence";
import { createWeeklyReviewQuery } from "~/server/vantage/weekly-review-query";
import type { AccessSubject, ItemAccess } from "~/server/workspace/item-access";
import {
    classifyFolders,
    folderAccessViews,
    folderShareNameNeeds,
    loadFolderAccessFacts,
    loadShareNames,
    type AccessView,
    type FolderAccessFacts,
} from "~/server/workspace/source-access";
import {
    FOLDER_SEPARATOR,
    UNFILED_FOLDER,
    expandFolderPaths,
    folderAncestors,
    folderIssueCopy,
    folderParentPath,
    folderPathIssue,
    isFolderOrDescendant,
    isUnfiledFolder,
    normalizeFolderPath,
} from "~/lib/folders/path";

/**
 * An expected outcome with its own HTTP status — the route reports it as-is.
 * The sentence may be a `Copy`: `message` is its English, and the route words
 * it in the reader's language (`folderErrorText`, ./words).
 */
export class FolderError extends Error {
    override readonly name = "FolderError";
    readonly code: string;
    readonly status: number;
    readonly copy: Copy | null;

    constructor(code: string, status: number, message: string | Copy) {
        super(typeof message === "string" ? message : englishCopy(message));
        this.code = code;
        this.status = status;
        this.copy = typeof message === "string" ? null : message;
    }
}

export interface FolderRecord {
    path: string;
    /** Sources directly in this folder. */
    documentCount: number;
    /** Backed by a `category` row, so it survives being emptied. */
    persisted: boolean;
    /** The `category` row behind a persisted folder; null while only implied. */
    categoryId: number | null;
    /** The folder, or an ancestor, is restricted to the people granted access. */
    restricted: boolean;
}

/** A folder as one person's rail sees it: who else can, and what they may do with it. */
export interface VisibleFolderRecord extends FolderRecord {
    access: AccessView;
}

/** Escape a literal for a LIKE pattern (Postgres escapes with a backslash by default). */
export function escapeLikeLiteral(value: string): string {
    return value.replace(/[\\%_]/g, match => `\\${match}`);
}

/** The LIKE pattern matching everything strictly beneath a folder. */
export function descendantPattern(path: string): string {
    return `${escapeLikeLiteral(path)}${FOLDER_SEPARATOR}%`;
}

function documentSubtree(companyId: bigint, path: string) {
    return and(
        eq(document.companyId, companyId),
        or(eq(document.category, path), like(document.category, descendantPattern(path)))
    );
}

function categorySubtree(companyId: bigint, path: string) {
    return and(
        eq(category.companyId, companyId),
        or(eq(category.name, path), like(category.name, descendantPattern(path)))
    );
}

function draftSubtree(companyId: bigint, path: string) {
    return and(
        eq(mindmaps.companyId, companyId),
        or(eq(mindmaps.folder, path), like(mindmaps.folder, descendantPattern(path)))
    );
}

/** `to || substr(column, len(from) + 1)` — the prefix rewrite, in SQL. */
function rewritePrefix(
    column: typeof document.category | typeof category.name | typeof mindmaps.folder,
    from: string,
    to: string
) {
    return sql<string>`${to} || substr(${column}, ${from.length + 1})`;
}

/** The rows behind the tree: persisted folders, document counts, restricted settings. */
async function loadFolderTable(companyId: bigint) {
    const [rows, counts, restrictedRows] = await Promise.all([
        db
            .select({ id: category.id, name: category.name })
            .from(category)
            .where(eq(category.companyId, companyId)),
        db
            .select({ path: document.category, count: sql<number>`count(*)::int` })
            .from(document)
            .where(eq(document.companyId, companyId))
            .groupBy(document.category),
        db
            .select({ categoryId: folderSettings.categoryId })
            .from(folderSettings)
            .where(
                and(
                    eq(folderSettings.companyId, companyId),
                    eq(folderSettings.visibility, "restricted")
                )
            ),
    ]);

    const persisted = new Map<string, number>();
    for (const row of rows) persisted.set(normalizeFolderPath(row.name), Number(row.id));
    const documentCounts = new Map<string, number>();
    for (const row of counts) {
        const path = normalizeFolderPath(row.path);
        documentCounts.set(path, (documentCounts.get(path) ?? 0) + Number(row.count));
    }
    const restrictedIds = new Set(restrictedRows.map(row => Number(row.categoryId)));
    // The id the access rules read for a path: the first row, as
    // `loadFolderLineage` takes it (the table has no unique (company, name)).
    const idByPath = new Map<string, number>();
    for (const row of [...rows].sort((a, b) => Number(a.id) - Number(b.id))) {
        const path = normalizeFolderPath(row.name);
        if (!idByPath.has(path)) idByPath.set(path, Number(row.id));
    }
    return { persisted, documentCounts, restrictedIds, idByPath };
}

function toRecords(table: Awaited<ReturnType<typeof loadFolderTable>>): FolderRecord[] {
    const { persisted, documentCounts, restrictedIds } = table;
    const restrictedPaths = [...persisted.entries()]
        .filter(([, id]) => restrictedIds.has(id))
        .map(([path]) => path);

    return expandFolderPaths([...persisted.keys(), ...documentCounts.keys()]).map(path => ({
        path,
        documentCount: documentCounts.get(path) ?? 0,
        persisted: persisted.has(path),
        categoryId: persisted.get(path) ?? null,
        // A restriction covers the folder and everything beneath it.
        restricted: restrictedPaths.some(restricted => isFolderOrDescendant(path, restricted)),
    }));
}

export async function listFolders(companyId: bigint): Promise<FolderRecord[]> {
    return toRecords(await loadFolderTable(companyId));
}

function visibleRecords(
    table: Awaited<ReturnType<typeof loadFolderTable>>,
    scope: DocumentScope,
    under?: string
): FolderRecord[] {
    const all = toRecords(table);
    const root = under === undefined ? null : normalizeFolderPath(under);
    return all.filter(
        folder =>
            (root === null || isFolderOrDescendant(folder.path, root)) &&
            (scope.kind === "everything" || scopeAllowsCategory(scope, folder.path))
    );
}

/** The caller's visible folders with the access rules' raw answer, and the facts it came from. */
export interface ClassifiedFolders {
    folders: FolderRecord[];
    /** Keyed by normalized path. */
    access: Map<string, ItemAccess>;
    facts: FolderAccessFacts;
}

/**
 * The folders the caller may see — all of them, or only `under` and what is
 * beneath it — each classified by the access rules, from one read of the
 * workspace's folder rows and grants. `listVisibleFolders` and the share
 * answers (`~/server/workspace/share-change`) both start here, so a row they
 * patch is the row the tree would load.
 */
export async function classifyVisibleFolders(
    companyId: bigint,
    scope: DocumentScope,
    subject: AccessSubject,
    under?: string
): Promise<ClassifiedFolders> {
    const table = await loadFolderTable(companyId);
    const folders = visibleRecords(table, scope, under);
    const facts = await loadFolderAccessFacts(companyId, {
        idByPath: table.idByPath,
        restrictedIds: table.restrictedIds,
    });
    const access = classifyFolders(
        folders.map(folder => folder.path),
        facts,
        subject
    );
    return { folders, access, facts };
}

/**
 * `listFolders`, minus every folder the caller may not see. With `subject`,
 * each folder also carries the caller's `access` (ADR-014): its audience
 * (workspace, shared, private), whether it sets that itself or inherits it,
 * whether they may edit or manage it, and — for a folder with its own
 * audience — the faces of who else has it. Worked out in memory from one
 * read of the workspace's grants and one of the names, not a lookup per
 * folder.
 */
export async function listVisibleFolders(
    companyId: bigint,
    scope: DocumentScope
): Promise<FolderRecord[]>;
export async function listVisibleFolders(
    companyId: bigint,
    scope: DocumentScope,
    subject: AccessSubject
): Promise<VisibleFolderRecord[]>;
export async function listVisibleFolders(
    companyId: bigint,
    scope: DocumentScope,
    subject?: AccessSubject
): Promise<FolderRecord[] | VisibleFolderRecord[]> {
    if (!subject) return visibleRecords(await loadFolderTable(companyId), scope);
    const { folders, access, facts } = await classifyVisibleFolders(companyId, scope, subject);
    const names = await loadShareNames(companyId, folderShareNameNeeds(access, facts, subject));
    const views = folderAccessViews(access, facts, subject, names);
    return folders.map(folder => ({ ...folder, access: views.get(folder.path)! }));
}

async function existingPaths(companyId: bigint): Promise<Set<string>> {
    return new Set((await listFolders(companyId)).map(folder => folder.path));
}

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Document writers take the tuple before its trigger takes the source fence. */
async function lockFolderDocuments(tx: Tx, companyId: bigint, path: string): Promise<number[]> {
    const documents = await tx
        .select({ id: document.id })
        .from(document)
        .where(documentSubtree(companyId, path))
        .orderBy(document.id)
        .for("update");
    const ids = documents.map(row => row.id);
    const query = createWeeklyReviewQuery(tx);
    await lockVantageSourceFences(query, ids.map(String), companyId.toString(), "update");
    await query(
        "INSERT INTO pdr_ai_v2_vantage_weekly_review_epochs(company_id) VALUES($1::bigint) ON CONFLICT DO NOTHING",
        [companyId.toString()]
    );
    await query(
        "SELECT version FROM pdr_ai_v2_vantage_weekly_review_epochs WHERE company_id=$1::bigint FOR UPDATE",
        [companyId.toString()]
    );
    return ids;
}

/** New subtree members require a new transaction before any more source locks. */
async function assertFolderDocuments(
    tx: Tx,
    companyId: bigint,
    path: string,
    expectedIds: readonly number[]
) {
    const current = await tx
        .select({ id: document.id })
        .from(document)
        .where(documentSubtree(companyId, path))
        .orderBy(document.id);
    if (
        current.length !== expectedIds.length ||
        current.some((row, index) => row.id !== expectedIds[index])
    )
        throw new FolderError("folder_changed", 409, "The folder changed. Try the move again.");
}

/** Insert a `category` row for the path and each ancestor that lacks one. */
async function ensureFolderRows(tx: Tx, companyId: bigint, path: string): Promise<string[]> {
    const wanted = [...folderAncestors(path), path];
    const present = new Set(
        (
            await tx
                .select({ name: category.name })
                .from(category)
                .where(and(eq(category.companyId, companyId), inArray(category.name, wanted)))
        ).map(row => normalizeFolderPath(row.name))
    );
    const missing = wanted.filter(candidate => !present.has(candidate));
    if (missing.length > 0) {
        await tx.insert(category).values(missing.map(name => ({ name, companyId })));
    }
    return missing;
}

function assertAcceptablePath(path: string): void {
    const issue = folderPathIssue(path);
    if (issue) throw new FolderError("invalid_folder", 400, folderIssueCopy(issue));
}

export async function createFolder(
    companyId: bigint,
    rawPath: string,
    /** Runs in the same transaction with the paths that were new (ADR-014 defaults). */
    onCreated?: (tx: Tx, created: string[]) => Promise<void>
): Promise<{ path: string; created: string[] }> {
    const path = normalizeFolderPath(rawPath);
    assertAcceptablePath(path);
    const created = await db.transaction(async tx => {
        const inserted = await ensureFolderRows(tx, companyId, path);
        if (onCreated) await onCreated(tx, inserted);
        return inserted;
    });
    return { path, created };
}

export interface RenameFolderResult {
    from: string;
    to: string;
    movedDocuments: number;
    renamedFolders: number;
}

/**
 * Rename or move a folder — the same operation: the path changes. Everything
 * beneath it follows. Refuses to move a folder into itself or onto a folder
 * that already exists, so nothing is ever silently merged.
 */
export async function renameFolder(
    companyId: bigint,
    rawFrom: string,
    rawTo: string,
    /**
     * Runs after the source locks in the same transaction, with normalized paths — ADR-014
     * uses it so a folder leaving the restricted folder it inherited from takes
     * that audience with it instead of becoming visible to everyone.
     */
    beforeMove?: (tx: Tx, from: string, to: string) => Promise<void>
): Promise<RenameFolderResult> {
    const from = normalizeFolderPath(rawFrom);
    const to = normalizeFolderPath(rawTo);

    if (isUnfiledFolder(from)) {
        throw new FolderError("unfiled_reserved", 400, {
            key: "sources.server.folders.unfiledCantMove",
            values: { unfiled: UNFILED_FOLDER },
        });
    }
    assertAcceptablePath(to);
    if (from === to) return { from, to, movedDocuments: 0, renamedFolders: 0 };
    if (isFolderOrDescendant(to, from)) {
        throw new FolderError("folder_cycle", 400, { key: "sources.server.folders.cycle" });
    }

    const existing = await existingPaths(companyId);
    if (!existing.has(from)) {
        throw new FolderError("folder_not_found", 404, { key: "sources.server.folders.notFound" });
    }
    if (existing.has(to)) {
        throw new FolderError("folder_exists", 409, {
            key: "sources.folderDialog.alreadyExists",
            values: { name: to.split(FOLDER_SEPARATOR).pop() ?? to },
        });
    }

    return db.transaction(async tx => {
        const documentIds = await lockFolderDocuments(tx, companyId, from);
        if (beforeMove) await beforeMove(tx, from, to);
        await assertFolderDocuments(tx, companyId, from, documentIds);
        const parent = folderParentPath(to);
        if (parent) await ensureFolderRows(tx, companyId, parent);

        const renamed = await tx
            .update(category)
            .set({ name: rewritePrefix(category.name, from, to) })
            .where(categorySubtree(companyId, from))
            .returning({ id: category.id });

        // A folder that only existed through its documents gets a row now, so
        // the rename is visible even if those documents move out later.
        if (renamed.length === 0) await ensureFolderRows(tx, companyId, to);

        const moved = documentIds.length
            ? await tx
                  .update(document)
                  .set({ category: rewritePrefix(document.category, from, to) })
                  .where(sql`${document.id}=ANY(${sql.param(documentIds.map(String))}::bigint[])`)
                  .returning({ id: document.id })
            : [];

        await tx
            .update(mindmaps)
            .set({ folder: rewritePrefix(mindmaps.folder, from, to) })
            .where(draftSubtree(companyId, from));

        await assertFolderDocuments(tx, companyId, from, []);

        return { from, to, movedDocuments: moved.length, renamedFolders: renamed.length };
    });
}

export interface DeleteFolderResult {
    path: string;
    /** Where the folder's sources went: its parent, or Unfiled at the top level. */
    destination: string;
    movedDocuments: number;
    deletedFolders: number;
}

/**
 * Remove a folder and its subfolders; the sources inside move up one level.
 * `beforeMove` runs after the source locks in the same transaction — ADR-014 carries a
 * deleted folder's restriction onto the documents it re-homes.
 */
export async function deleteFolder(
    companyId: bigint,
    rawPath: string,
    beforeMove?: (tx: Tx, path: string) => Promise<void>
): Promise<DeleteFolderResult> {
    const path = normalizeFolderPath(rawPath);
    if (isUnfiledFolder(path)) {
        throw new FolderError("unfiled_reserved", 400, {
            key: "sources.server.folders.unfiledCantDelete",
            values: { unfiled: UNFILED_FOLDER },
        });
    }
    const existing = await existingPaths(companyId);
    if (!existing.has(path)) {
        throw new FolderError("folder_not_found", 404, { key: "sources.server.folders.notFound" });
    }

    const destination = folderParentPath(path) ?? UNFILED_FOLDER;

    return db.transaction(async tx => {
        const documentIds = await lockFolderDocuments(tx, companyId, path);
        if (beforeMove) await beforeMove(tx, path);
        await assertFolderDocuments(tx, companyId, path, documentIds);
        const moved = documentIds.length
            ? await tx
                  .update(document)
                  .set({ category: destination })
                  .where(sql`${document.id}=ANY(${sql.param(documentIds.map(String))}::bigint[])`)
                  .returning({ id: document.id })
            : [];
        // Drafts whose access came from inside the subtree were sent to
        // Unfiled by `beforeMove`; the rest move up with the documents.
        await tx.update(mindmaps).set({ folder: destination }).where(draftSubtree(companyId, path));
        const deleted = await tx
            .delete(category)
            .where(categorySubtree(companyId, path))
            .returning({ id: category.id });
        await assertFolderDocuments(tx, companyId, path, []);
        return { path, destination, movedDocuments: moved.length, deletedFolders: deleted.length };
    });
}
