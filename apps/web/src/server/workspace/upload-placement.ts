import { and, eq, inArray } from "drizzle-orm";
import { category } from "@launchstack/store/schema";
import {
    MAX_FOLDER_PATH_CHARS,
    folderAncestors,
    folderIssueCopy,
    folderParentPath,
    isUnfiledFolder,
    normalizeFolderPath,
} from "~/lib/folders/path";
import { resolveMemberContext, type WorkspaceContext } from "~/lib/require-workspace-context";
import { db } from "~/server/db";
import {
    FolderError,
    folderPathsInUse,
    lockFolderNamespace,
    uploadFolderChanged,
} from "~/server/folders";
import type { Tx } from "./db-types";
import { loadCanonicalFolderRows } from "./folder-rows";
import {
    accessSubject,
    folderAccessFrom,
    levelAtLeast,
    loadFolderLineageFromRows,
    type FolderFact,
} from "./item-access";
import { applyDocumentAccessDefaults, applyNewUploadTreeDefaults } from "./ownership";

export interface UploadPlacement {
    beforeInsert(tx: Tx): Promise<string>;
    afterInsert(tx: Tx, doc: { id: number; category: string | null }): Promise<void>;
}

export interface UploadFolderSelection {
    expectedFolderId?: number;
    expectedFolderPath?: string;
    expectExistingFolder?: boolean;
}

function accessDenied() {
    return new FolderError("forbidden", 403, { key: "sources.server.errors.folderEditDenied" });
}

async function requireFolderEdit(
    actor: WorkspaceContext,
    lineage: readonly FolderFact[],
    executor: Tx
) {
    const subject = await accessSubject(actor, executor);
    if (
        !actor.can("documents.upload") ||
        !levelAtLeast(folderAccessFrom(lineage, subject).level, "edit")
    )
        throw accessDenied();
}

/**
 * Capture the identities used to authorize the requested path. A missing row
 * is meaningful: a new folder may be created, but a former restricted folder
 * must never turn into a request for an implicit folder with the old name.
 */
export async function prepareUploadPlacement(
    actor: WorkspaceContext,
    rawPath?: string,
    selection: UploadFolderSelection = {}
): Promise<UploadPlacement> {
    const path = normalizeFolderPath(rawPath);
    const unfiled = isUnfiledFolder(path);
    const paths = [...folderAncestors(path), path];
    const lineagePaths = [...paths].reverse();
    const expectedPath = normalizeFolderPath(selection.expectedFolderPath ?? path);
    const { expectedFolderId } = selection;
    const enforceSelection =
        expectedFolderId !== undefined ||
        selection.expectedFolderPath !== undefined ||
        selection.expectExistingFolder === true;
    if (enforceSelection && !paths.includes(expectedPath)) throw uploadFolderChanged();
    // Unfiled is a virtual bucket. Validate a supplied legacy picker ID, but
    // keep its row out of the loose upload's permissions.
    const lookupPaths = unfiled && expectedFolderId === undefined ? [] : paths;
    // A legacy folder can exist solely through a descendant or document. Read
    // that evidence and the ACL lineage from the same preflight snapshot.
    const { rows, lineage, implicit, implied } = await db.transaction(
        async tx => {
            const selected =
                expectedFolderId === undefined
                    ? []
                    : await tx
                          .select({ id: category.id, name: category.name })
                          .from(category)
                          .where(
                              and(
                                  eq(category.companyId, actor.companyId),
                                  eq(category.id, expectedFolderId)
                              )
                          );
            if (
                expectedFolderId !== undefined &&
                (!selected[0] || normalizeFolderPath(selected[0].name) !== expectedPath)
            )
                throw uploadFolderChanged();
            const rows = await loadCanonicalFolderRows(tx, actor.companyId, lookupPaths, selected);
            const lineage = await loadFolderLineageFromRows(tx, lineagePaths, rows);
            const implicit = unfiled
                ? []
                : lineage.filter(folder => folder.categoryId === null).map(folder => folder.path);
            const implied = await folderPathsInUse(tx, actor.companyId, implicit, true);
            if (enforceSelection) {
                const selectedId = lineage.find(folder => folder.path === expectedPath)?.categoryId;
                if (
                    expectedFolderId !== undefined
                        ? selectedId !== expectedFolderId
                        : !isUnfiledFolder(expectedPath) &&
                          !selectedId &&
                          !implied.has(expectedPath)
                )
                    throw uploadFolderChanged();
            }
            await requireFolderEdit(actor, unfiled ? [] : lineage, tx);
            return { rows, lineage, implicit, implied };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
    );
    const root = paths[0]!;
    const newTree = implicit.includes(root) && !implied.has(root);

    return {
        async beforeInsert(tx) {
            // An absent exact name can gain a canonical row. Serialize guarded
            // creators in that namespace before taking any category row locks.
            if (implicit.length || rows.some(row => row.name !== normalizeFolderPath(row.name)))
                await lockFolderNamespace(tx, actor.companyId, [path]);
            // Include the submitted ID in the ordered lineage locks so a
            // real rename or delete cannot race registration.
            const locked = rows.length
                ? await tx
                      .select({ id: category.id, name: category.name })
                      .from(category)
                      .where(
                          and(
                              eq(category.companyId, actor.companyId),
                              inArray(
                                  category.id,
                                  rows.map(row => row.id)
                              )
                          )
                      )
                      .orderBy(category.id)
                      .for("share")
                : [];
            const lockedPaths = new Map(locked.map(row => [row.id, normalizeFolderPath(row.name)]));
            if (
                expectedFolderId !== undefined &&
                lockedPaths.get(expectedFolderId) !== expectedPath
            )
                throw uploadFolderChanged();
            const currentRows = await loadCanonicalFolderRows(
                tx,
                actor.companyId,
                lookupPaths,
                locked
            );
            const currentIds = new Map(
                currentRows.map(row => [normalizeFolderPath(row.name), row.id])
            );
            if (
                lineage.some(
                    folder =>
                        (currentIds.get(folder.path) ?? null) !== folder.categoryId ||
                        (folder.categoryId !== null &&
                            lockedPaths.get(folder.categoryId) !== folder.path)
                )
            )
                throw uploadFolderChanged();
            const currentImplied = await folderPathsInUse(tx, actor.companyId, implicit, true);
            if (implicit.some(p => currentImplied.has(p) !== implied.has(p)))
                throw uploadFolderChanged();

            const current = await resolveMemberContext(actor.authUserId, actor.companyId, tx);
            if (!current || current.userPk !== actor.userPk) throw accessDenied();
            const lockedLineage = unfiled
                ? []
                : await loadFolderLineageFromRows(tx, lineagePaths, locked);
            await requireFolderEdit(current, lockedLineage, tx);

            if (unfiled) return path;

            // The read scope uses stored prefixes. Keep the locked destination's
            // spelling, and extend an existing prefix when materializing children.
            const storedNames = new Map(
                locked.map(row => [normalizeFolderPath(row.name), row.name])
            );
            const newRows = [];
            for (const candidate of paths) {
                if (storedNames.has(candidate)) continue;
                const parent = folderParentPath(candidate);
                const storedParent = parent ? storedNames.get(parent) : undefined;
                const name =
                    parent && storedParent
                        ? storedParent + candidate.slice(parent.length)
                        : candidate;
                if ([...name].length > MAX_FOLDER_PATH_CHARS)
                    throw new FolderError(
                        "invalid_folder",
                        400,
                        folderIssueCopy({ code: "pathTooLong", max: MAX_FOLDER_PATH_CHARS })
                    );
                storedNames.set(candidate, name);
                newRows.push({ companyId: actor.companyId, name });
            }
            if (newRows.length) await tx.insert(category).values(newRows);
            return storedNames.get(path)!;
        },
        async afterInsert(tx, doc) {
            if (normalizeFolderPath(doc.category) !== path) throw uploadFolderChanged();
            if (newTree) await applyNewUploadTreeDefaults(tx, actor, paths);
            await applyDocumentAccessDefaults(tx, actor, doc);
        },
    };
}
