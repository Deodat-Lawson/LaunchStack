/**
 * What a share answers with: the rows it changed, as the lists would now
 * load them, and the people it added, raised and removed.
 *
 * Changing who has a folder changes every row beneath it — a folder's
 * audience passes down to its subfolders and files — so the answer carries
 * all of them and the client patches them in place instead of reloading the
 * tree. Each access object is built by the very functions `/api/folders`
 * (`classifyVisibleFolders`) and `/api/fetchDocument` (`classifyDocuments`)
 * use, from one read of the facts, so a patched row is the row a reload would
 * draw.
 */

import { and, eq, like, or } from "drizzle-orm";

import { document } from "@launchstack/store/schema";
import { db } from "~/server/db";
import { isGrantLevel, type GrantLevel } from "~/lib/authz/permissions";
import { resolveDocumentScope, scopedDocumentWhere } from "~/lib/authz/scope";
import type { DocumentScope } from "~/lib/authz/scope-types";
import { normalizeFolderPath } from "~/lib/folders/path";
import type { WorkspaceContext } from "~/lib/require-workspace-context";
import { classifyVisibleFolders, descendantPattern } from "~/server/folders";

import type { GrantDiff } from "./grants";
import type { AccessSubject } from "./item-access";
import {
    classifyDocuments,
    documentAccessViews,
    documentShareNameNeeds,
    folderAccessViews,
    folderShareNameNeeds,
    loadDocumentAccessFacts,
    loadFolderAccessFacts,
    loadShareNames,
    sharePrincipalView,
    sortSharePrincipals,
    type AccessView,
    type DocumentAccessView,
    type SharePrincipalView,
} from "./source-access";

/** The rows a share changed, each as its list would now load it. */
export interface ShareRows {
    /** As `/api/folders` lists them: the folder and every folder beneath it the caller sees. */
    folders: { path: string; access: AccessView }[];
    /** As `/api/fetchDocument` lists them: every file in or beneath it the caller sees. */
    documents: { id: number; access: DocumentAccessView }[];
}

/** The answer to an add / set / remove request (`PATCH …/access`). */
export interface ShareChange extends ShareRows {
    /** Principals who had no grant and now have one. */
    added: SharePrincipalView[];
    /** Principals an `add` raised; `from` is the level Undo puts back with `set`. */
    raised: (SharePrincipalView & { from: GrantLevel })[];
    /** Principals whose grant was taken away. */
    removed: SharePrincipalView[];
}

/** What a share is about: one document, or a folder and everything in it. */
export type ShareTarget = { documentId: number } | { folderPath: string };

/** The caller as the access rules see them, from group ids the write path already read. */
export function shareSubject(ctx: WorkspaceContext, groupIds: ReadonlySet<string>): AccessSubject {
    return {
        userPk: ctx.userPk.toString(),
        role: ctx.role,
        groupIds,
        permissions: ctx.permissions,
    };
}

/**
 * The caller's read scope as a new request would resolve it. The context
 * memoises its scope for the request, and the write may just have changed
 * what the caller can see.
 */
function freshScope(ctx: WorkspaceContext): Promise<DocumentScope> {
    return resolveDocumentScope({
        companyId: ctx.companyId,
        userPk: ctx.userPk,
        role: ctx.role,
        permissions: ctx.permissions,
    });
}

/** The rows a share on `target` changed, as the lists would load them now. Call it after the write. */
export async function shareRows(
    ctx: WorkspaceContext,
    subject: AccessSubject,
    target: ShareTarget
): Promise<ShareRows> {
    const scope = await freshScope(ctx);
    const scoped = scopedDocumentWhere(ctx.companyId, scope);
    const docColumns = { id: document.id, category: document.category };

    if ("documentId" in target) {
        const [docs, folderFacts, documentFacts] = await Promise.all([
            db
                .select(docColumns)
                .from(document)
                .where(and(scoped, eq(document.id, target.documentId)))
                .limit(1),
            loadFolderAccessFacts(ctx.companyId),
            loadDocumentAccessFacts(ctx.companyId),
        ]);
        const items = classifyDocuments(
            docs.map(d => ({ id: Number(d.id), category: d.category })),
            documentFacts,
            folderFacts,
            subject
        );
        const names = await loadShareNames(
            ctx.companyId,
            documentShareNameNeeds(items, documentFacts, subject, ctx.authUserId)
        );
        const views = documentAccessViews(items, documentFacts, subject, ctx.authUserId, names);
        return { folders: [], documents: [...views].map(([id, access]) => ({ id, access })) };
    }

    const root = normalizeFolderPath(target.folderPath);
    const [folders, documentFacts, docs] = await Promise.all([
        classifyVisibleFolders(ctx.companyId, scope, subject, root),
        loadDocumentAccessFacts(ctx.companyId),
        db
            .select(docColumns)
            .from(document)
            .where(
                and(
                    scoped,
                    or(
                        eq(document.category, root),
                        like(document.category, descendantPattern(root))
                    )
                )
            ),
    ]);
    const documentItems = classifyDocuments(
        docs.map(d => ({ id: Number(d.id), category: d.category })),
        documentFacts,
        folders.facts,
        subject
    );
    const names = await loadShareNames(
        ctx.companyId,
        documentShareNameNeeds(
            documentItems,
            documentFacts,
            subject,
            ctx.authUserId,
            folderShareNameNeeds(folders.access, folders.facts, subject)
        )
    );
    const folderViews = folderAccessViews(folders.access, folders.facts, subject, names);
    const documentViews = documentAccessViews(
        documentItems,
        documentFacts,
        subject,
        ctx.authUserId,
        names
    );
    return {
        folders: folders.folders.map(folder => ({
            path: folder.path,
            access: folderViews.get(folder.path)!,
        })),
        documents: [...documentViews].map(([id, access]) => ({ id, access })),
    };
}

/** The people a plan added, raised and removed, named; `names` is `principalNames` over the diff. */
export function sharePrincipalChanges(
    plan: GrantDiff & { raised: GrantDiff["changed"] },
    names: ReadonlyMap<string, string>
): Pick<ShareChange, "added" | "raised" | "removed"> {
    const views = <T>(items: readonly T[], view: (item: T) => SharePrincipalView | null) =>
        items.map(view).filter((v): v is SharePrincipalView => v !== null);
    const raised: (SharePrincipalView & { from: GrantLevel })[] = [];
    for (const change of plan.raised) {
        const view = sharePrincipalView({ ...change, level: change.to }, names);
        if (view && isGrantLevel(change.from)) raised.push({ ...view, from: change.from });
    }
    return {
        added: sortSharePrincipals(views(plan.added, g => sharePrincipalView(g, names))),
        raised: sortSharePrincipals(raised),
        removed: sortSharePrincipals(views(plan.removed, g => sharePrincipalView(g, names))),
    };
}
