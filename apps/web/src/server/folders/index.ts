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
import { canonicalFolderRows } from "~/lib/folders/canonical";
import { loadCanonicalFolderRows } from "~/server/workspace/folder-rows";
import { scopeAllowsCategory, type DocumentScope } from "~/lib/authz/scope-types";
import { and, eq, like, or, sql } from "drizzle-orm";
import { category, document } from "@launchstack/store/schema";

import type { Copy } from "~/i18n/copy";
import { englishCopy } from "~/i18n/translate";
import { db } from "~/server/db";
import type { Executor } from "~/server/workspace/db-types";
import type { AccessSubject } from "~/server/workspace/item-access";
import {
    accessViewOf,
    classifyFolders,
    loadFolderAccessFacts,
    type AccessView,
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

export function uploadFolderChanged() {
    return new FolderError("folder_changed", 409, {
        key: "sources.server.errors.uploadFolderChanged",
    });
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

    // Use the same folder identity for access facts and for the picker.
    const persisted = new Map<string, number>();
    for (const row of canonicalFolderRows(rows))
        persisted.set(normalizeFolderPath(row.name), Number(row.id));
    const documentCounts = new Map<string, number>();
    for (const row of counts) {
        const path = normalizeFolderPath(row.path);
        documentCounts.set(path, (documentCounts.get(path) ?? 0) + Number(row.count));
    }
    const restrictedIds = new Set(restrictedRows.map(row => Number(row.categoryId)));
    return { persisted, documentCounts, restrictedIds };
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

/**
 * `listFolders`, minus every folder the caller may not see. With `subject`,
 * each folder also carries the caller's `access` (ADR-014): its audience
 * (workspace, shared, private), whether it sets that itself or inherits it,
 * and whether they may edit or manage it — worked out in memory from one
 * read of the workspace's grants, not a lookup per folder.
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
    const table = await loadFolderTable(companyId);
    const all = toRecords(table);
    const visible =
        scope.kind === "everything"
            ? all
            : all.filter(folder => scopeAllowsCategory(scope, folder.path));
    if (!subject) return visible;
    const facts = await loadFolderAccessFacts(companyId, {
        idByPath: table.persisted,
        restrictedIds: table.restrictedIds,
    });
    const access = classifyFolders(
        visible.map(folder => folder.path),
        facts,
        subject
    );
    return visible.map(folder => ({
        ...folder,
        access: accessViewOf(access.get(folder.path)!),
    }));
}

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Include paths implied by descendants, even when the path has no category row of its own. */
export async function folderPathsInUse(
    executor: Executor,
    companyId: bigint,
    paths: string[],
    includeDrafts = false
): Promise<Set<string>> {
    if (!paths.length) return new Set();
    const drafts = includeDrafts
        ? sql`OR EXISTS (SELECT 1 FROM ${mindmaps} WHERE ${mindmaps.companyId}=${companyId}
                AND (${mindmaps.folder}=p.path OR ${mindmaps.folder} LIKE p.descendants))`
        : sql.empty();
    const rows = await executor.execute<{ path: string }>(sql`
        SELECT p.path FROM unnest(${sql.param(paths)}::text[],
            ${sql.param(paths.map(descendantPattern))}::text[]) AS p(path, descendants)
        WHERE EXISTS (SELECT 1 FROM ${category} WHERE ${category.companyId}=${companyId}
                  AND (${category.name}=p.path OR ${category.name} LIKE p.descendants))
           OR EXISTS (SELECT 1 FROM ${document} WHERE ${document.companyId}=${companyId}
                  AND (${document.category}=p.path OR ${document.category} LIKE p.descendants))
           ${drafts}`);
    return new Set(rows.map(row => row.path));
}

/**
 * A missing category has no row to lock, and category names are not unique.
 * Serialize namespace changes per workspace and top-level folder, in the same
 * order for a move between two trees. Uploads with every row present need
 * only their row locks.
 */
export async function lockFolderNamespace(tx: Tx, companyId: bigint, paths: string[]) {
    const roots = [...new Set(paths.map(path => path.split(FOLDER_SEPARATOR)[0]!))].sort();
    for (const root of roots) {
        const key = `folder-tree:${companyId}:${root}`;
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    }
}

/** A folder operation locks category rows in ID order, then documents in ID order, then ACL/default rows. */
async function lockMutationCategories(tx: Tx, companyId: bigint, path: string, to?: string) {
    await lockFolderNamespace(tx, companyId, to ? [path, to] : [path]);
    const rows = await tx
        .select({ id: category.id, name: category.name })
        .from(category)
        .where(eq(category.companyId, companyId));
    if (
        canonicalFolderRows(rows).some(
            row =>
                row.name !== normalizeFolderPath(row.name) && isFolderOrDescendant(row.name, path)
        )
    ) {
        // These mutations rewrite exact string prefixes. Rewriting documents
        // without their canonical category could detach them from its ACL.
        throw new FolderError("legacy_folder_path", 409, {
            key: "sources.server.folders.legacyPathCannotChange",
        });
    }
    return tx
        .select({ name: category.name })
        .from(category)
        .where(categorySubtree(companyId, path))
        .orderBy(category.id)
        .for("update");
}

async function lockMutationDocuments(tx: Tx, companyId: bigint, path: string) {
    // A move changes the category, never the document key. FK readers can keep their key-share lock.
    const rows = await tx
        .select({ id: document.id })
        .from(document)
        .where(documentSubtree(companyId, path))
        .orderBy(document.id)
        .for("no key update");
    return rows.map(row => String(row.id));
}

/** Insert a `category` row for the path and each ancestor that lacks one. */
async function ensureFolderRows(tx: Tx, companyId: bigint, path: string): Promise<string[]> {
    const wanted = [...folderAncestors(path), path];
    const present = new Set(
        (await loadCanonicalFolderRows(tx, companyId, wanted)).map(row =>
            normalizeFolderPath(row.name)
        )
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
        await lockFolderNamespace(tx, companyId, [path]);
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
     * Runs after folder and document locks in the same transaction, with the normalized paths — ADR-014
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

    return db.transaction(async tx => {
        const folders = await lockMutationCategories(tx, companyId, from, to);
        const existing = await folderPathsInUse(tx, companyId, [from, to]);
        if (!existing.has(from)) {
            throw new FolderError("folder_not_found", 404, {
                key: "sources.server.folders.notFound",
            });
        }
        if (existing.has(to) || (await loadCanonicalFolderRows(tx, companyId, [to])).length) {
            throw new FolderError("folder_exists", 409, {
                key: "sources.folderDialog.alreadyExists",
                values: { name: to.split(FOLDER_SEPARATOR).pop() ?? to },
            });
        }
        const parent = folderParentPath(to);
        if (parent) await ensureFolderRows(tx, companyId, parent);
        // An implied source may need a row for its inherited audience. Create it
        // in the folder-lock phase so the ACL callback never has to create one.
        const impliedSource = !folders.some(folder => folder.name === from);
        if (impliedSource) await tx.insert(category).values({ companyId, name: from });
        const documentIds = await lockMutationDocuments(tx, companyId, from);
        if (beforeMove) await beforeMove(tx, from, to);

        const renamed = await tx
            .update(category)
            .set({ name: rewritePrefix(category.name, from, to) })
            .where(categorySubtree(companyId, from))
            .returning({ id: category.id });

        const moved = await tx
            .update(document)
            .set({ category: rewritePrefix(document.category, from, to) })
            .where(sql`${document.id} = ANY(${sql.param(documentIds)}::bigint[])`)
            .returning({ id: document.id });

        await tx
            .update(mindmaps)
            .set({ folder: rewritePrefix(mindmaps.folder, from, to) })
            .where(draftSubtree(companyId, from));

        return {
            from,
            to,
            movedDocuments: moved.length,
            renamedFolders: renamed.length - Number(impliedSource),
        };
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
 * `beforeMove` runs after folder and document locks in the same transaction — ADR-014 uses it to carry a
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
    const destination = folderParentPath(path) ?? UNFILED_FOLDER;

    return db.transaction(async tx => {
        await lockMutationCategories(tx, companyId, path);
        if (!(await folderPathsInUse(tx, companyId, [path])).has(path))
            throw new FolderError("folder_not_found", 404, {
                key: "sources.server.folders.notFound",
            });
        const documentIds = await lockMutationDocuments(tx, companyId, path);
        if (beforeMove) await beforeMove(tx, path);
        const moved = await tx
            .update(document)
            .set({ category: destination })
            .where(sql`${document.id} = ANY(${sql.param(documentIds)}::bigint[])`)
            .returning({ id: document.id });
        // Drafts whose access came from inside the subtree were sent to
        // Unfiled by `beforeMove`; the rest move up with the documents.
        await tx.update(mindmaps).set({ folder: destination }).where(draftSubtree(companyId, path));
        const deleted = await tx
            .delete(category)
            .where(categorySubtree(companyId, path))
            .returning({ id: category.id });
        return { path, destination, movedDocuments: moved.length, deletedFolders: deleted.length };
    });
}
