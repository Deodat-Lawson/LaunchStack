/**
 * Who can see one document — the exception mechanism. An unrestricted
 * document follows its folder; a restricted one is visible only to the
 * principals in `document_grants`. No role reads past a restriction (ADR-014).
 */

import { and, eq } from "drizzle-orm";

import { document } from "@launchstack/store/schema";
import { db } from "~/server/db";
import { documentGrants, documentSettings } from "~/server/db/schema";
import type { WorkspaceContext } from "~/lib/require-workspace-context";
import { recordAuditEvent } from "~/lib/authz/audit";
import { scopedDocumentWhere } from "~/lib/authz/scope";

import { recordActivity } from "./activity";
import { forbidden, notFound } from "./errors";
import { notifyShared } from "./notifications";
import {
    canManageDocument as canManageDocumentAccess,
    countAudience,
    loadFolderLineage,
    documentOwner,
    inheritedAudience,
    workspaceName,
    type InheritedAudience,
    type OwnerView,
} from "./item-access";
import { isUnfiledFolder, normalizeFolderPath } from "~/lib/folders/path";
import { copy } from "~/i18n/copy";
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

export interface DocumentAccessView {
    document: { id: number; title: string; category: string };
    restricted: boolean;
    grants: GrantView[];
    audienceCount: number;
    canManage: boolean;
    /** What "not restricted" means: its folder's audience (or the workspace's, when loose). */
    inheritsFrom: InheritedAudience & { folder: string | null };
    owner: OwnerView | null;
    workspaceName: string;
}

interface DocumentRef {
    id: number;
    title: string;
    category: string;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

async function loadVisibleDocument(
    ctx: WorkspaceContext,
    documentId: number
): Promise<DocumentRef> {
    const scope = await ctx.documentScope();
    const [row] = await db
        .select({ id: document.id, title: document.title, category: document.category })
        .from(document)
        .where(and(scopedDocumentWhere(ctx.companyId, scope), eq(document.id, documentId)))
        .limit(1);
    if (!row) throw notFound(copy("team.server.errors.documentNotFound"));
    return { id: Number(row.id), title: row.title, category: row.category };
}

async function documentRestricted(documentId: number): Promise<boolean> {
    const [row] = await db
        .select({ restricted: documentSettings.restricted })
        .from(documentSettings)
        .where(eq(documentSettings.documentId, BigInt(documentId)))
        .limit(1);
    return row?.restricted === true;
}

async function documentGrantRows(documentId: number): Promise<GrantRow[]> {
    const rows = await db
        .select({
            id: documentGrants.id,
            principalType: documentGrants.principalType,
            principalId: documentGrants.principalId,
            level: documentGrants.level,
        })
        .from(documentGrants)
        .where(eq(documentGrants.documentId, BigInt(documentId)));
    return rows.map(r => ({ ...r, id: Number(r.id) }));
}

/** Manage level on the document (its own grants, or its folder's when it has none of its own). */
async function canManageDocument(ctx: WorkspaceContext, doc: DocumentRef): Promise<boolean> {
    return canManageDocumentAccess(ctx, doc);
}

async function buildView(ctx: WorkspaceContext, doc: DocumentRef): Promise<DocumentAccessView> {
    const [restricted, grants, members] = await Promise.all([
        documentRestricted(doc.id),
        documentGrantRows(doc.id),
        activeMemberPrincipals(ctx.companyId),
    ]);
    const names = await principalNames(ctx.companyId, grants);
    const loose = isUnfiledFolder(doc.category);
    const [audienceCount, inherited, owner, wsName, canManage] = await Promise.all([
        // By the read rules themselves: the folder's whole lineage, the
        // document's own restriction, and anyone added to the document.
        loadFolderLineage(ctx.companyId, doc.category).then(lineage =>
            countAudience(members, lineage, { restricted, grants })
        ),
        inheritedAudience(ctx.companyId, loose ? null : normalizeFolderPath(doc.category)),
        documentOwner(doc.id),
        workspaceName(ctx.companyId),
        canManageDocument(ctx, doc),
    ]);
    return {
        document: doc,
        restricted,
        grants: toGrantViews(grants, names),
        audienceCount,
        canManage,
        inheritsFrom: { ...inherited, folder: loose ? null : normalizeFolderPath(doc.category) },
        owner,
        workspaceName: wsName,
    };
}

export async function getDocumentAccess(
    ctx: WorkspaceContext,
    documentId: number
): Promise<DocumentAccessView> {
    const doc = await loadVisibleDocument(ctx, documentId);
    return buildView(ctx, doc);
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * Writes a grant diff — and, for the dialog's save, a change of restriction —
 * with the audit lines, the "shared with you" notices and the one team-feed
 * line a save makes. The dialog's PUT and the row's PATCH both write through
 * here, so they leave the same trail.
 */
async function writeDocumentAccess(
    ctx: WorkspaceContext,
    doc: DocumentRef,
    diff: GrantDiff,
    restricted: { from: boolean; to: boolean }
): Promise<Map<string, string>> {
    const documentKey = BigInt(doc.id);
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
                    .insert(documentSettings)
                    .values({
                        documentId: documentKey,
                        companyId: ctx.companyId,
                        restricted: true,
                        updatedBy: ctx.authUserId,
                    })
                    .onConflictDoNothing();
            } else {
                await tx
                    .delete(documentSettings)
                    .where(eq(documentSettings.documentId, documentKey));
            }
            await recordAuditEvent(tx, {
                companyId: ctx.companyId,
                actorUserId: ctx.authUserId,
                action: restricted.to ? "document.restricted" : "document.unrestricted",
                targetType: "document",
                targetId: doc.id,
                detail: { title: doc.title },
            });
        }

        for (const grant of diff.added) {
            await tx.insert(documentGrants).values({
                companyId: ctx.companyId,
                documentId: documentKey,
                principalType: grant.principalType,
                principalId: grant.principalId,
                level: grant.level,
                grantedBy: ctx.authUserId,
            });
            await notifyShared(tx, {
                companyId: ctx.companyId,
                actorUserId: ctx.authUserId,
                targetType: "document",
                targetId: doc.id,
                targetLabel: doc.title,
                level: grant.level,
                principals: [grant],
            });
            await recordAuditEvent(tx, {
                companyId: ctx.companyId,
                actorUserId: ctx.authUserId,
                action: "document.grant_added",
                targetType: "document",
                targetId: doc.id,
                detail: { ...grant, principalName: principalNameOf(grant), title: doc.title },
            });
        }
        for (const change of diff.changed) {
            await tx
                .update(documentGrants)
                .set({ level: change.to })
                .where(eq(documentGrants.id, change.id));
            await recordAuditEvent(tx, {
                companyId: ctx.companyId,
                actorUserId: ctx.authUserId,
                action: "document.grant_changed",
                targetType: "document",
                targetId: doc.id,
                detail: {
                    principalType: change.principalType,
                    principalId: change.principalId,
                    principalName: principalNameOf(change),
                    from: change.from,
                    to: change.to,
                    title: doc.title,
                },
            });
        }
        for (const removed of diff.removed) {
            await tx.delete(documentGrants).where(eq(documentGrants.id, removed.id));
            await recordAuditEvent(tx, {
                companyId: ctx.companyId,
                actorUserId: ctx.authUserId,
                action: "document.grant_removed",
                targetType: "document",
                targetId: doc.id,
                detail: {
                    principalType: removed.principalType,
                    principalId: removed.principalId,
                    principalName: principalNameOf(removed),
                    level: removed.level,
                    title: doc.title,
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
                targetType: "document",
                targetId: doc.id,
                targetLabel: doc.title,
                targetPath: doc.category,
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
 * The dialog's save: the whole grant set and the restriction at once. Answers
 * with the dialog's view and, in `rows`, the document's row as the documents
 * list would now load it.
 */
export async function setDocumentAccess(
    ctx: WorkspaceContext,
    documentId: number,
    input: { restricted: boolean; grants: GrantInput[] }
): Promise<DocumentAccessView & { rows: ShareRows }> {
    const doc = await loadVisibleDocument(ctx, documentId);
    const [groupIds, existing, currentlyRestricted] = await Promise.all([
        callerGroupIds(ctx.userPk),
        documentGrantRows(doc.id),
        documentRestricted(doc.id),
    ]);

    if (!(await canManageDocument(ctx, doc))) {
        throw forbidden(copy("team.server.errors.cannotChangeDocumentAccess"));
    }

    const desired = await validatePrincipals(ctx.companyId, input.grants);
    // Restricting a document hides it from everyone not granted, the person
    // doing it included; keep a manage-level grant that reaches you.
    if (input.restricted && !hasManageGrant(ctx, groupIds, desired)) {
        throw forbidden(copy("team.server.errors.keepManageGrant"));
    }

    const diff = diffGrants(existing, desired);
    await writeDocumentAccess(ctx, doc, diff, {
        from: currentlyRestricted,
        to: input.restricted,
    });

    const [view, rows] = await Promise.all([
        buildView(ctx, doc),
        shareRows(ctx, shareSubject(ctx, groupIds), { documentId: doc.id }),
    ]);
    return { ...view, rows };
}

/**
 * The row's share box: add people (raising, never lowering, anyone who
 * already has it), put a raised level back (`set`), or take people away —
 * leaving everyone else's grant and the restriction as they are. Answers with
 * the document's row as the documents list would now load it, and who was
 * added, raised and removed.
 */
export async function changeDocumentPeople(
    ctx: WorkspaceContext,
    documentId: number,
    input: PeopleChangeInput
): Promise<ShareChange> {
    const doc = await loadVisibleDocument(ctx, documentId);
    const [groupIds, existing, restricted] = await Promise.all([
        callerGroupIds(ctx.userPk),
        documentGrantRows(doc.id),
        documentRestricted(doc.id),
    ]);

    if (!(await canManageDocument(ctx, doc))) {
        throw forbidden(copy("team.server.errors.cannotChangeDocumentAccess"));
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
    // A restricted document is seen only by its grants; keep one that lets
    // you manage it.
    if (restricted && !hasManageGrant(ctx, groupIds, grantsAfter(existing, plan))) {
        throw forbidden(copy("team.server.errors.keepManageGrant"));
    }

    const names = await writeDocumentAccess(ctx, doc, plan, {
        from: restricted,
        to: restricted,
    });
    const rows = await shareRows(ctx, shareSubject(ctx, groupIds), { documentId: doc.id });
    return { ...rows, ...sharePrincipalChanges(plan, names) };
}
