/**
 * Resolves a person's `DocumentScope` and turns it into SQL.
 *
 * Five small indexed reads in one round, only when a route reads documents:
 * the restricted folders and restricted documents of the workspace, the
 * caller's group ids, and every folder and document grant that could reach
 * the caller (to them, a group they are in, or any role). A grant on a
 * restricted folder or document opens it; a grant anywhere else may reach
 * into a place that only inherits a restriction. Which grants actually reach
 * the caller (them, one of their groups, or their role) is decided in code.
 *
 * Nobody reads past a restriction by role (ADR-014): private means private,
 * Owners and Admins included. `folders.manage` governs workspace-wide folders;
 * a restricted folder is reached only through a grant — to the person, one of
 * their groups, or their role.
 */

import { and, eq, inArray, notInArray, or, sql, type AnyColumn, type SQL } from "drizzle-orm";

import { category, document } from "@launchstack/store/schema";
import { db } from "~/server/db";
import type { Executor } from "~/server/workspace/db-types";
import {
    documentGrants,
    documentSettings,
    folderGrants,
    folderSettings,
    workspaceGroupMembers,
} from "~/server/db/schema";

import { normalizeRoleSlug, type Permission } from "./permissions";
import {
    SCOPE_EVERYTHING,
    SCOPE_NOTHING,
    scopeAllowsCategory,
    scopeAllowsDocument,
    scopeDefaultAllow,
    scopeFolderRules,
    type DocumentScope,
} from "./scope-types";

export interface ScopeSubject {
    readonly companyId: bigint;
    readonly userPk: bigint;
    readonly role: string;
    readonly permissions: ReadonlySet<Permission>;
}

interface GrantRow {
    principalType: string;
    principalId: string;
}

function principalMatches(
    row: GrantRow,
    subject: { userPk: string; groupIds: ReadonlySet<string>; role: string }
): boolean {
    switch (row.principalType) {
        case "user":
            return row.principalId === subject.userPk;
        case "group":
            return subject.groupIds.has(row.principalId);
        case "role":
            return normalizeRoleSlug(row.principalId) === subject.role;
        default:
            return false;
    }
}

export async function resolveDocumentScope(
    subject: ScopeSubject,
    executor: Executor = db
): Promise<DocumentScope> {
    if (!subject.permissions.has("documents.read")) return SCOPE_NOTHING;

    const role = normalizeRoleSlug(subject.role);
    const isGuest = role === "guest";

    // 1. What is restricted in this workspace, which principals is the caller,
    //    and which grants could reach them? One round: no read waits on
    //    another (the grants query reads the caller's groups itself).
    const [restrictedFolders, restrictedDocuments, groupRows, grantRows] = await Promise.all([
        executor
            .select({ categoryId: folderSettings.categoryId, name: category.name })
            .from(folderSettings)
            .innerJoin(category, eq(category.id, folderSettings.categoryId))
            .where(
                and(
                    eq(folderSettings.companyId, subject.companyId),
                    eq(folderSettings.visibility, "restricted")
                )
            ),
        executor
            .select({ documentId: documentSettings.documentId, category: document.category })
            .from(documentSettings)
            .innerJoin(document, eq(document.id, documentSettings.documentId))
            .where(
                and(
                    eq(documentSettings.companyId, subject.companyId),
                    eq(documentSettings.restricted, true)
                )
            ),
        executor
            .select({ groupId: workspaceGroupMembers.groupId })
            .from(workspaceGroupMembers)
            .where(eq(workspaceGroupMembers.userId, subject.userPk)),
        grantsThatCouldReach(subject.companyId, subject.userPk, executor),
    ]);

    if (!isGuest && restrictedFolders.length === 0 && restrictedDocuments.length === 0) {
        return SCOPE_EVERYTHING;
    }

    const principal = {
        userPk: subject.userPk.toString(),
        groupIds: new Set(groupRows.map(g => g.groupId.toString())),
        role,
    };

    // 2. Which grants reach the caller? On a restricted folder or document a
    //    grant opens it. Anywhere else it is a reach-in candidate (step 3).
    //    Every grant that could reach the caller is in `grantRows`, so these
    //    are exactly the grants on the restricted items that do.
    const restrictedFolderIds = new Set(restrictedFolders.map(f => f.categoryId.toString()));
    const restrictedDocumentIds = new Set(restrictedDocuments.map(d => d.documentId.toString()));
    const grantedFolderIds = new Set<string>();
    const reachInFolders = new Set<string>();
    for (const row of grantRows.folderRows) {
        if (!principalMatches(row, principal)) continue;
        const id = row.categoryId.toString();
        if (restrictedFolderIds.has(id)) grantedFolderIds.add(id);
        else reachInFolders.add(row.name);
    }
    const grantedDocumentIds = new Set<string>();
    const reachInDocuments = new Map<number, string | null>();
    for (const row of grantRows.documentRows) {
        if (!principalMatches(row, principal)) continue;
        const id = row.documentId.toString();
        if (restrictedDocumentIds.has(id)) grantedDocumentIds.add(id);
        else reachInDocuments.set(Number(row.documentId), row.category);
    }

    const grantedCategories: string[] = [];
    const deniedCategories: string[] = [];
    for (const f of restrictedFolders) {
        (grantedFolderIds.has(f.categoryId.toString()) ? grantedCategories : deniedCategories).push(
            f.name
        );
    }

    const allowedDocumentIds: number[] = [];
    const deniedDocumentIds: number[] = [];
    for (const d of restrictedDocuments) {
        (grantedDocumentIds.has(d.documentId.toString())
            ? allowedDocumentIds
            : deniedDocumentIds
        ).push(Number(d.documentId));
    }

    // 3. Reach-in grants (ADR-014): a person added to a folder or file that
    //    only *inherits* a restriction — "Same as Q4 planning", plus Ada — sees
    //    it although they are not on the restricted folder's list. Only grants
    //    that change the answer are kept, so the scope grows with what was
    //    shared into closed places, not with everything someone uploaded.
    const interim: DocumentScope = isGuest
        ? {
              kind: "only",
              allowedCategories: grantedCategories,
              deniedCategories,
              deniedDocumentIds,
              allowedDocumentIds,
          }
        : {
              kind: "except",
              deniedCategories,
              allowedCategories: grantedCategories,
              deniedDocumentIds,
              allowedDocumentIds,
          };
    for (const path of reachInFolders) {
        if (!scopeAllowsCategory(interim, path)) grantedCategories.push(path);
    }
    for (const [id, folder] of reachInDocuments) {
        if (!scopeAllowsCategory(interim, folder ?? "")) allowedDocumentIds.push(id);
    }

    if (isGuest) {
        return {
            kind: "only",
            allowedCategories: grantedCategories,
            deniedCategories,
            deniedDocumentIds,
            allowedDocumentIds,
        };
    }

    if (
        deniedCategories.length === 0 &&
        deniedDocumentIds.length === 0 &&
        allowedDocumentIds.length === 0
    ) {
        return SCOPE_EVERYTHING;
    }

    // Granted folders ride along as carve-outs: a granted subfolder beneath a
    // denied folder stays visible, because the nearest restricted ancestor wins.
    return {
        kind: "except",
        deniedCategories,
        allowedCategories: grantedCategories,
        deniedDocumentIds,
        allowedDocumentIds,
    };
}

/**
 * Every grant that could reach the caller, on any folder or document of the
 * workspace, restricted or not: to them, to a group they are in, or to a role
 * (which role is matched in code). The caller's groups are read here in SQL,
 * so this need not wait for them. Like the restricted lists, it keeps only
 * grants whose folder or document exists.
 */
async function grantsThatCouldReach(companyId: bigint, userPk: bigint, executor: Executor) {
    const reaches = (table: typeof folderGrants | typeof documentGrants) =>
        or(
            and(eq(table.principalType, "user"), eq(table.principalId, userPk.toString())),
            and(
                eq(table.principalType, "group"),
                inArray(
                    table.principalId,
                    executor
                        .select({ id: sql<string>`${workspaceGroupMembers.groupId}::text` })
                        .from(workspaceGroupMembers)
                        .where(eq(workspaceGroupMembers.userId, userPk))
                )
            ),
            eq(table.principalType, "role")
        );
    const [folderRows, documentRows] = await Promise.all([
        executor
            .select({
                categoryId: folderGrants.categoryId,
                name: category.name,
                principalType: folderGrants.principalType,
                principalId: folderGrants.principalId,
            })
            .from(folderGrants)
            .innerJoin(category, eq(category.id, folderGrants.categoryId))
            .where(and(eq(folderGrants.companyId, companyId), reaches(folderGrants))),
        executor
            .select({
                documentId: documentGrants.documentId,
                category: document.category,
                principalType: documentGrants.principalType,
                principalId: documentGrants.principalId,
            })
            .from(documentGrants)
            .innerJoin(document, eq(document.id, documentGrants.documentId))
            .where(and(eq(documentGrants.companyId, companyId), reaches(documentGrants))),
    ]);
    return { folderRows, documentRows };
}

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------

/** Escape a literal for a LIKE pattern (Postgres escapes with a backslash by default). */
function escapeLikeLiteral(value: string): string {
    return value.replace(/[\\%_]/g, match => `\\${match}`);
}

/** The LIKE pattern matching everything strictly beneath a folder path. */
function descendantPattern(path: string): string {
    return `${escapeLikeLiteral(path)}/%`;
}

/**
 * The folder half of the scope as one CASE over a folder-path column
 * (`document.category` unless told otherwise), rules deepest first, so the
 * nearest restricted ancestor decides. `undefined` means the folders impose
 * no filter. Exported for other rows filed in folders — mindmap drafts — so
 * they are listed by exactly the rule documents are.
 */
export function folderScopePredicate(
    scope: DocumentScope,
    column: AnyColumn = document.category
): SQL | undefined {
    const rules = scopeFolderRules(scope);
    const otherwise = scopeDefaultAllow(scope);
    if (rules.length === 0) return otherwise ? undefined : sql`false`;
    const whens = rules.map(
        rule =>
            sql`WHEN (${column} = ${rule.path} OR ${column} LIKE ${descendantPattern(rule.path)}) THEN ${rule.allow ? sql`true` : sql`false`}`
    );
    return sql`(CASE ${sql.join(whens, sql` `)} ELSE ${otherwise ? sql`true` : sql`false`} END)`;
}

/**
 * The scope as a predicate over the engine `document` table. `undefined` for
 * `everything`, so callers can `and(...)` it in unconditionally.
 */
export function documentScopePredicate(scope: DocumentScope): SQL | undefined {
    if (scope.kind === "everything") return undefined;

    // `document.id` is a bigserial in number mode, so the values are numbers.
    const allowedIds = [...scope.allowedDocumentIds];
    const deniedIds = [...scope.deniedDocumentIds];

    let base = folderScopePredicate(scope);
    if (deniedIds.length > 0) {
        const notDenied = notInArray(document.id, deniedIds);
        base = base ? and(base, notDenied) : notDenied;
    }
    if (allowedIds.length > 0 && base) {
        base = or(base, inArray(document.id, allowedIds));
    }
    return base;
}

/** `company_id = ? AND <scope>` — the predicate every document read goes through. */
export function scopedDocumentWhere(companyId: bigint, scope: DocumentScope): SQL {
    const predicate = documentScopePredicate(scope);
    const base = eq(document.companyId, companyId);
    return predicate ? and(base, predicate)! : base;
}

/** Re-checks a row the SQL already filtered — cheap, and the belt to the braces. */
export function scopeAllows(
    scope: DocumentScope,
    doc: { id: number | bigint; category: string | null }
): boolean {
    return scopeAllowsDocument(scope, { id: Number(doc.id), category: doc.category });
}
