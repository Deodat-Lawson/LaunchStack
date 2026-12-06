import { and, eq, inArray } from "drizzle-orm";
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
import type { Tx } from "./db-types";
import { accessSubject, folderAccessFrom, levelAtLeast, loadFolderLineage } from "./item-access";
import { applyDocumentCreationDefaults, applyNewUploadTreeDefaults } from "./ownership";

export interface UploadPlacement {
    beforeInsert(tx: Tx): Promise<void>;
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
    lineage: Awaited<ReturnType<typeof loadFolderLineage>>,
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
    const paths = [...folderAncestors(path), path];
    const expectedPath = normalizeFolderPath(selection.expectedFolderPath ?? path);
    const enforceSelection =
        selection.expectedFolderId !== undefined ||
        selection.expectedFolderPath !== undefined ||
        selection.expectExistingFolder === true;
    if (enforceSelection && !paths.includes(expectedPath)) throw uploadFolderChanged();
    // A legacy folder can exist solely through a descendant or document. Read
    // that evidence and the ACL lineage from the same preflight snapshot.
    const { lineage, implicit, implied } = await db.transaction(
        async tx => {
            const lineage = await loadFolderLineage(actor.companyId, path, tx);
            const implicit = isUnfiledFolder(path)
                ? []
                : lineage.filter(folder => folder.categoryId === null).map(folder => folder.path);
            const implied = await folderPathsInUse(tx, actor.companyId, implicit, true);
            if (enforceSelection) {
                const selectedId = lineage.find(folder => folder.path === expectedPath)?.categoryId;
                if (
                    selection.expectedFolderId !== undefined
                        ? selectedId !== selection.expectedFolderId
                        : !isUnfiledFolder(expectedPath) &&
                          !selectedId &&
                          !implied.has(expectedPath)
                )
                    throw uploadFolderChanged();
            }
            await requireFolderEdit(actor, lineage, tx);
            return { lineage, implicit, implied };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
    );
    const newTree = implicit.includes(paths[0]!) && !implied.has(paths[0]!);

    return {
        async beforeInsert(tx) {
            // Existing paths use ordinary shared row locks. The extra namespace
            // lock protects absent names while a new or legacy implied path is materialized.
            if (implicit.length) await lockFolderNamespace(tx, actor.companyId, [path]);
            const locked = await tx
                .select({ id: category.id, name: category.name })
                .from(category)
                .where(and(eq(category.companyId, actor.companyId), inArray(category.name, paths)))
                .orderBy(category.id)
                .for("share");
            // As in loadFolderLineage, the lowest ID governs legacy duplicate names.
            if (
                (selection.expectedFolderId !== undefined &&
                    !locked.some(
                        row => row.id === selection.expectedFolderId && row.name === expectedPath
                    )) ||
                lineage.some(
                    folder =>
                        (locked.find(row => row.name === folder.path)?.id ?? null) !==
                        folder.categoryId
                )
            )
                throw uploadFolderChanged();
            const currentImplied = await folderPathsInUse(tx, actor.companyId, implicit, true);
            if (implicit.some(p => currentImplied.has(p) !== implied.has(p)))
                throw uploadFolderChanged();

            const current = await resolveMemberContext(actor.authUserId, actor.companyId, tx);
            if (!current || current.userPk !== actor.userPk) throw accessDenied();
            await requireFolderEdit(
                current,
                await loadFolderLineage(actor.companyId, path, tx),
                tx
            );
            if (implicit.length) {
                // These new rows are locked by our inserts until commit. Existing
                // implied folders retain their current audience and ownership.
                await tx
                    .insert(category)
                    .values(
                        paths
                            .filter(p => implicit.includes(p))
                            .map(name => ({ companyId: actor.companyId, name }))
                    );
            }
        },
        async afterInsert(tx, doc) {
            if (normalizeFolderPath(doc.category) !== path) throw uploadFolderChanged();
            if (newTree) await applyNewUploadTreeDefaults(tx, actor, paths);
            await applyDocumentCreationDefaults(tx, actor, [doc]);
        },
    };
}
