/**
 * Who can see a folder. A folder is the engine `category` row; with no
 * `folder_settings` row it follows its parent (workspace-wide at the top),
 * with one it is restricted to the principals in `folder_grants`. Changing
 * that needs manage level on the folder (`~/server/workspace/item-access`):
 * a grant on it or its governing folder, or `folders.manage` while nothing
 * above restricts it. No role reads or manages past a restriction (ADR-014).
 */

import { and, eq } from "drizzle-orm";

import { category } from "@launchstack/store/schema";
import { db } from "~/server/db";
import { folderGrants, folderSettings } from "~/server/db/schema";
import type { WorkspaceContext } from "~/lib/require-workspace-context";
import { recordAuditEvent } from "~/lib/authz/audit";
import type { FolderVisibility } from "~/lib/authz/permissions";
import { scopeAllowsCategory } from "~/lib/authz/scope-types";
import { folderParentPath, normalizeFolderPath } from "~/lib/folders/path";
import { createFolder } from "~/server/folders";
import { copy } from "~/i18n/copy";

import {
    canManageFolderPath,
    countAudience,
    folderAccess,
    loadFolderLineage,
    folderOwner,
    inheritedAudience,
    workspaceName,
    type InheritedAudience,
    type OwnerView,
} from "./item-access";

import { recordActivity } from "./activity";
import { forbidden, notFound } from "./errors";
import { notifyShared } from "./notifications";
import {
    activeMemberPrincipals,
    callerGroupIds,
    diffGrants,
    grantsAfter,
    hasManageGrant,
    normalizePrincipalRefs,
    planPeopleChange,
    principalNames,
    toGrantViews,
    validatePrincipals,
    type GrantDiff,
    type GrantInput,
    type GrantRow,
    type GrantView,
    type PeopleChangeInput,
} from "./grants";
import {
    shareRows,
    sharePrincipalChanges,
    shareSubject,
    type ShareChange,
    type ShareRows,
} from "./share-change";

export interface FolderAccessView {
    folder: { id: number; name: string };
    /** `restricted` only when the folder has its own audience; inheriting reads `workspace`. */
    visibility: FolderVisibility;
    grants: GrantView[];
    audienceCount: number;
    canManage: boolean;
    /** What "not restricted" means here: the workspace, or the restricted folder above. */
    inheritsFrom: InheritedAudience;
    /** Who made it (null for folders from before ADR-014). */
    owner: OwnerView | null;
    workspaceName: string;
}

interface FolderRef {
    id: number;
    name: string;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

async function loadFolder(companyId: bigint, categoryId: number): Promise<FolderRef> {
    const [row] = await db
        .select({ id: category.id, name: category.name })
        .from(category)
        .where(and(eq(category.companyId, companyId), eq(category.id, categoryId)))
        .limit(1);
    if (!row) throw notFound(copy("team.server.errors.folderNotFound"));
    return { id: Number(row.id), name: row.name };
}

export async function folderRestricted(categoryId: number): Promise<boolean> {
    const [row] = await db
        .select({ visibility: folderSettings.visibility })
        .from(folderSettings)
        .where(eq(folderSettings.categoryId, BigInt(categoryId)))
        .limit(1);
    return row?.visibility === "restricted";
}

export async function folderGrantRows(categoryId: number): Promise<GrantRow[]> {
    const rows = await db
        .select({
            id: folderGrants.id,
            principalType: folderGrants.principalType,
            principalId: folderGrants.principalId,
            level: folderGrants.level,
        })
        .from(folderGrants)
        .where(eq(folderGrants.categoryId, BigInt(categoryId)));
    return rows.map(r => ({ ...r, id: Number(r.id) }));
}

/** Manage level on this folder: a grant on it or its governing folder, or `folders.manage` when nothing restricts it. */
export async function canManageFolder(ctx: WorkspaceContext, categoryId: number): Promise<boolean> {
    const folder = await loadFolder(ctx.companyId, categoryId);
    return canManageFolderPath(ctx, folder.name);
}

async function requireVisibleFolder(ctx: WorkspaceContext, categoryId: number): Promise<FolderRef> {
    const folder = await loadFolder(ctx.companyId, categoryId);
    const scope = await ctx.documentScope();
    if (!scopeAllowsCategory(scope, folder.name))
        throw notFound(copy("team.server.errors.folderNotFound"));
    return folder;
}

async function buildView(ctx: WorkspaceContext, folder: FolderRef): Promise<FolderAccessView> {
    const [restricted, grants, members, inheritsFrom, owner, wsName, access] = await Promise.all([
        folderRestricted(folder.id),
        folderGrantRows(folder.id),
        activeMemberPrincipals(ctx.companyId),
        inheritedAudience(ctx.companyId, folderParentPath(folder.name)),
        folderOwner(folder.id),
        workspaceName(ctx.companyId),
        folderAccess(ctx, folder.name),
    ]);
    const names = await principalNames(ctx.companyId, grants);
    // By the read rules themselves: an inheriting folder is seen by whoever
    // sees the folder it inherits from, plus anyone added to it directly.
    const audienceCount = countAudience(
        members,
        await loadFolderLineage(ctx.companyId, folder.name)
    );
    return {
        folder,
        visibility: restricted ? "restricted" : "workspace",
        grants: toGrantViews(grants, names),
        audienceCount,
        canManage: access.level === "manage",
        inheritsFrom,
        owner,
        workspaceName: wsName,
    };
}

export async function getFolderAccess(
    ctx: WorkspaceContext,
    categoryId: number
): Promise<FolderAccessView> {
    const folder = await requireVisibleFolder(ctx, categoryId);
    return buildView(ctx, folder);
}

async function findFolderByPath(companyId: bigint, path: string): Promise<FolderRef | null> {
    const [row] = await db
        .select({ id: category.id, name: category.name })
        .from(category)
        .where(and(eq(category.companyId, companyId), eq(category.name, path)))
        .limit(1);
    return row ? { id: Number(row.id), name: row.name } : null;
}

/**
 * Folders are paths, and a folder that exists only through the documents in
 * it (or as an implied ancestor) has no `category` row yet. Reading its
 * access answers "visible to the workspace, no grants" without writing
 * anything; saving stores the row first (`folders.manage` required for that,
 * since it is the same act as creating the folder).
 */
export async function getFolderAccessByPath(
    ctx: WorkspaceContext,
    rawPath: string
): Promise<FolderAccessView> {
    const path = normalizeFolderPath(rawPath);
    const existing = await findFolderByPath(ctx.companyId, path);
    if (existing) return getFolderAccess(ctx, existing.id);

    const scope = await ctx.documentScope();
    if (!scopeAllowsCategory(scope, path))
        throw notFound(copy("team.server.errors.folderNotFound"));
    const [members, inheritsFrom, wsName, access, lineage] = await Promise.all([
        activeMemberPrincipals(ctx.companyId),
        inheritedAudience(ctx.companyId, folderParentPath(path)),
        workspaceName(ctx.companyId),
        folderAccess(ctx, path),
        loadFolderLineage(ctx.companyId, path),
    ]);
    return {
        folder: { id: 0, name: path },
        visibility: "workspace",
        grants: [],
        // Implied inside a restricted folder, it is seen by that folder's
        // audience — not the whole workspace.
        audienceCount: countAudience(members, lineage),
        canManage: access.level === "manage",
        inheritsFrom,
        owner: null,
        workspaceName: wsName,
    };
}

/**
 * The folder's stored row, storing it first when the folder exists only
 * through its documents (or as an implied ancestor) — the same act as
 * creating it, so it needs manage level on the path.
 */
async function storedFolderByPath(ctx: WorkspaceContext, rawPath: string): Promise<FolderRef> {
    const path = normalizeFolderPath(rawPath);
    let folder = await findFolderByPath(ctx.companyId, path);
    if (!folder) {
        if (!(await canManageFolderPath(ctx, path))) {
            throw forbidden(copy("team.server.errors.notFolderManager"));
        }
        await createFolder(ctx.companyId, path);
        folder = await findFolderByPath(ctx.companyId, path);
        if (!folder) throw notFound(copy("team.server.errors.folderNotFound"));
    }
    return folder;
}

export async function setFolderAccessByPath(
    ctx: WorkspaceContext,
    rawPath: string,
    input: { visibility: FolderVisibility; grants: GrantInput[] }
): Promise<FolderAccessView & { rows: ShareRows }> {
    const folder = await storedFolderByPath(ctx, rawPath);
    return setFolderAccess(ctx, folder.id, input);
}

/** `changeFolderPeople`, addressed by path; stores the folder first when it has no row yet. */
export async function changeFolderPeopleByPath(
    ctx: WorkspaceContext,
    rawPath: string,
    input: PeopleChangeInput
): Promise<ShareChange> {
    const folder = await storedFolderByPath(ctx, rawPath);
    return changeFolderPeople(ctx, folder.id, input);
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * Writes a grant diff — and, for the dialog's save, a change of visibility —
 * with the audit lines, the "shared with you" notices and the one team-feed
 * line a save makes. The dialog's PUT and the row's PATCH both write through
 * here, so they leave the same trail.
 */
async function writeFolderAccess(
    ctx: WorkspaceContext,
    folder: FolderRef,
    diff: GrantDiff,
    restricted: { from: boolean; to: boolean }
): Promise<Map<string, string>> {
    const categoryKey = BigInt(folder.id);
    // Names for the audit sentences: "gave Ada view", not "gave user 7 view".
    const auditNames = await principalNames(ctx.companyId, [
        ...diff.added,
        ...diff.changed,
        ...diff.removed,
    ]);
    const principalNameOf = (ref: { principalType: string; principalId: string }) =>
        auditNames.get(`${ref.principalType}:${ref.principalId}`) ?? ref.principalId;

    await db.transaction(async tx => {
        if (restricted.to !== restricted.from) {
            if (restricted.to) {
                await tx
                    .insert(folderSettings)
                    .values({
                        categoryId: categoryKey,
                        companyId: ctx.companyId,
                        visibility: "restricted",
                        updatedBy: ctx.authUserId,
                    })
                    .onConflictDoNothing();
            } else {
                await tx.delete(folderSettings).where(eq(folderSettings.categoryId, categoryKey));
            }
            await recordAuditEvent(tx, {
                companyId: ctx.companyId,
                actorUserId: ctx.authUserId,
                action: "folder.visibility_changed",
                targetType: "folder",
                targetId: folder.id,
                detail: {
                    name: folder.name,
                    from: restricted.from ? "restricted" : "workspace",
                    to: restricted.to ? "restricted" : "workspace",
                },
            });
        }

        for (const grant of diff.added) {
            await tx.insert(folderGrants).values({
                companyId: ctx.companyId,
                categoryId: categoryKey,
                principalType: grant.principalType,
                principalId: grant.principalId,
                level: grant.level,
                grantedBy: ctx.authUserId,
            });
            await notifyShared(tx, {
                companyId: ctx.companyId,
                actorUserId: ctx.authUserId,
                targetType: "folder",
                targetId: folder.id,
                targetLabel: folder.name,
                targetPath: folder.name,
                level: grant.level,
                principals: [grant],
            });
            await recordAuditEvent(tx, {
                companyId: ctx.companyId,
                actorUserId: ctx.authUserId,
                action: "folder.grant_added",
                targetType: "folder",
                targetId: folder.id,
                detail: { ...grant, principalName: principalNameOf(grant), name: folder.name },
            });
        }
        for (const change of diff.changed) {
            await tx
                .update(folderGrants)
                .set({ level: change.to })
                .where(eq(folderGrants.id, change.id));
            await recordAuditEvent(tx, {
                companyId: ctx.companyId,
                actorUserId: ctx.authUserId,
                action: "folder.grant_changed",
                targetType: "folder",
                targetId: folder.id,
                detail: {
                    principalType: change.principalType,
                    principalId: change.principalId,
                    principalName: principalNameOf(change),
                    from: change.from,
                    to: change.to,
                    name: folder.name,
                },
            });
        }
        for (const removed of diff.removed) {
            await tx.delete(folderGrants).where(eq(folderGrants.id, removed.id));
            await recordAuditEvent(tx, {
                companyId: ctx.companyId,
                actorUserId: ctx.authUserId,
                action: "folder.grant_removed",
                targetType: "folder",
                targetId: folder.id,
                detail: {
                    principalType: removed.principalType,
                    principalId: removed.principalId,
                    principalName: principalNameOf(removed),
                    level: removed.level,
                    name: folder.name,
                },
            });
        }

        // The team feed: one line per save, naming what changed. A save that
        // only raised someone's level adds none.
        const opened = restricted.to !== restricted.from && !restricted.to;
        const closed = restricted.to !== restricted.from && restricted.to;
        if (opened || diff.added.length > 0 || closed || diff.removed.length > 0) {
            await recordActivity(tx, {
                companyId: ctx.companyId,
                actorUserId: ctx.authUserId,
                verb: opened || diff.added.length > 0 ? "shared" : "unshared",
                targetType: "folder",
                targetId: folder.id,
                targetLabel: folder.name,
                targetPath: folder.name,
                detail: {
                    everyone: opened,
                    restricted: closed,
                    added: diff.added.map(principalNameOf),
                    removed: diff.removed.map(principalNameOf),
                },
            });
        }
    });
    return auditNames;
}

/**
 * The dialog's save: the whole grant set and the visibility at once. Answers
 * with the dialog's view and, in `rows`, the folder and everything in it as
 * the lists would now load them.
 */
export async function setFolderAccess(
    ctx: WorkspaceContext,
    categoryId: number,
    input: { visibility: FolderVisibility; grants: GrantInput[] }
): Promise<FolderAccessView & { rows: ShareRows }> {
    const folder = await requireVisibleFolder(ctx, categoryId);
    const [groupIds, existing, currentlyRestricted] = await Promise.all([
        callerGroupIds(ctx.userPk),
        folderGrantRows(folder.id),
        folderRestricted(folder.id),
    ]);

    if (!(await canManageFolderPath(ctx, folder.name))) {
        throw forbidden(copy("team.server.errors.notFolderManager"));
    }

    const desired = await validatePrincipals(ctx.companyId, input.grants);
    const wantRestricted = input.visibility === "restricted";
    // Restricting a folder hides it from everyone not granted — the person
    // doing it included, since no role reads past a restriction.
    if (wantRestricted && !hasManageGrant(ctx, groupIds, desired)) {
        throw forbidden(copy("team.server.errors.keepManageGrant"));
    }

    const diff = diffGrants(existing, desired);
    await writeFolderAccess(ctx, folder, diff, { from: currentlyRestricted, to: wantRestricted });

    const [view, rows] = await Promise.all([
        buildView(ctx, folder),
        shareRows(ctx, shareSubject(ctx, groupIds), { folderPath: folder.name }),
    ]);
    return { ...view, rows };
}

/**
 * The row's share box: add people (raising, never lowering, anyone who
 * already has it), put a raised level back (`set`), or take people away —
 * leaving everyone else's grant and the visibility as they are. Answers with
 * the folder and everything in it as the lists would now load them, and who
 * was added, raised and removed.
 */
export async function changeFolderPeople(
    ctx: WorkspaceContext,
    categoryId: number,
    input: PeopleChangeInput
): Promise<ShareChange> {
    const folder = await requireVisibleFolder(ctx, categoryId);
    const [groupIds, existing, restricted] = await Promise.all([
        callerGroupIds(ctx.userPk),
        folderGrantRows(folder.id),
        folderRestricted(folder.id),
    ]);

    if (!(await canManageFolderPath(ctx, folder.name))) {
        throw forbidden(copy("team.server.errors.notFolderManager"));
    }

    // Only the principals being given access are checked: an existing grant
    // may name a former member, and taking it away must still work.
    const [add, set] = await Promise.all([
        validatePrincipals(ctx.companyId, input.add ?? []),
        validatePrincipals(ctx.companyId, input.set ?? []),
    ]);
    const plan = planPeopleChange(existing, {
        add,
        set,
        remove: normalizePrincipalRefs(input.remove ?? []),
    });
    // A restricted folder is seen only by its grants; keep one that lets you
    // manage it.
    if (restricted && !hasManageGrant(ctx, groupIds, grantsAfter(existing, plan))) {
        throw forbidden(copy("team.server.errors.keepManageGrant"));
    }

    const names = await writeFolderAccess(ctx, folder, plan, { from: restricted, to: restricted });
    const rows = await shareRows(ctx, shareSubject(ctx, groupIds), { folderPath: folder.name });
    return { ...rows, ...sharePrincipalChanges(plan, names) };
}
