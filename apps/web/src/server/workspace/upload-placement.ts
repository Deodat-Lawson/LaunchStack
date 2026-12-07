import { and, eq, inArray, or } from "drizzle-orm";
import { category } from "@launchstack/store/schema";
import { folderAncestors, isUnfiledFolder, normalizeFolderPath } from "~/lib/folders/path";
import { resolveMemberContext, type WorkspaceContext } from "~/lib/require-workspace-context";
import { db } from "~/server/db";
import {
    FolderError,
    folderPathsInUse,
    lockFolderNamespace,
    uploadFolderChanged,
} from "~/server/folders";
import { findDocumentByCreationKey } from "~/server/services/document-creation";
import { neverOwned } from "./added-documents";
import type { Tx } from "./db-types";
import { loadCanonicalFolderRows } from "./folder-rows";
import { accessSubject, folderAccessFrom, levelAtLeast, loadFolderLineage } from "./item-access";
import { applyDocumentAccessDefaults, claimNewFolderPath } from "./ownership";

export interface UploadPlacement {
    beforeInsert(tx: Tx, creationKeys: readonly string[]): Promise<number | undefined>;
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
    rawPath: string | undefined,
    executor: Tx
) {
    if (!actor.can("documents.upload")) throw accessDenied();
    if (rawPath === undefined) return;

    const [lineage, subject] = await Promise.all([
        loadFolderLineage(actor.companyId, rawPath, executor),
        accessSubject(actor, executor),
    ]);
    if (!levelAtLeast(folderAccessFrom(lineage, subject).level, "edit")) throw accessDenied();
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
    const { rows, idsByPath, implicit, implied } = await db.transaction(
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
            const idsByPath = new Map(rows.map(row => [normalizeFolderPath(row.name), row.id]));
            const implicit = unfiled ? [] : paths.filter(candidate => !idsByPath.has(candidate));
            const implied = await folderPathsInUse(tx, actor.companyId, implicit, true);
            if (
                enforceSelection &&
                expectedFolderId === undefined &&
                !isUnfiledFolder(expectedPath) &&
                !idsByPath.has(expectedPath) &&
                !implied.has(expectedPath)
            )
                throw uploadFolderChanged();
            await requireFolderEdit(actor, rawPath, tx);
            return { rows, idsByPath, implicit, implied };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
    );
    const root = paths[0]!;
    const lockIds = new Set(rows.map(row => row.id));
    if (expectedFolderId !== undefined) lockIds.add(expectedFolderId);

    return {
        async beforeInsert(tx, creationKeys) {
            // An absent exact name can gain a canonical row. Serialize guarded
            // creators in that namespace before taking any category row locks.
            if (implicit.length || rows.some(row => row.name !== normalizeFolderPath(row.name)))
                await lockFolderNamespace(tx, actor.companyId, [path]);
            // A previously selected row can keep its identity even after the
            // picker starts preferring a newly created exact spelling.
            const locked = lockIds.size
                ? await tx
                      .select({ id: category.id, name: category.name })
                      .from(category)
                      .where(
                          and(
                              eq(category.companyId, actor.companyId),
                              or(
                                  inArray(category.id, [...lockIds]),
                                  inArray(category.name, lookupPaths)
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
                paths.some(candidate => {
                    const savedId = idsByPath.get(candidate);
                    return (
                        currentIds.get(candidate) !== savedId ||
                        (savedId !== undefined && lockedPaths.get(savedId) !== candidate)
                    );
                })
            )
                throw uploadFolderChanged();
            const currentImplied = await folderPathsInUse(tx, actor.companyId, implicit, true);
            if (implicit.some(p => currentImplied.has(p) !== implied.has(p)))
                throw uploadFolderChanged();

            const current = await resolveMemberContext(actor.authUserId, actor.companyId, tx);
            if (!current || current.userPk !== actor.userPk) throw accessDenied();
            await requireFolderEdit(current, rawPath, tx);

            // Main claims a private tree only when the exact root is absent and
            // the raw subtree has no older documents or drafts. Run its shared
            // check before inserting new documents, under the namespace lock.
            if (unfiled || locked.some(row => row.name === root)) return;
            const existing = await Promise.all(
                creationKeys.map(key => findDocumentByCreationKey(actor.companyId, key, tx))
            );
            const replay = existing.every(doc => doc !== null) ? existing[0] : undefined;
            if (replay && !(await neverOwned(replay.id, tx))) return;
            const claimed = await claimNewFolderPath(tx, actor, path, replay ? [replay.id] : []);
            if (claimed) return replay?.id;
        },
        async afterInsert(tx, doc) {
            if (normalizeFolderPath(doc.category) !== path) throw uploadFolderChanged();
            await applyDocumentAccessDefaults(tx, actor, doc);
        },
    };
}
