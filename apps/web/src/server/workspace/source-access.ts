/**
 * Who can see each folder and file in a list, for the caller, in bulk
 * (ADR-014 §6 — the Sources rail's Workspace / Shared / Private sections).
 *
 * `item-access` answers one item at a time with two or three reads each; a
 * list of hundreds would be hundreds of round trips. Here the facts are read
 * once per request — every folder row, every restricted folder and document,
 * every grant — and the same pure rules (`folderAccessFrom`,
 * `documentAccessFrom`) run over them in memory, so the rail's labels can
 * never disagree with what the write paths enforce.
 *
 * The classifiers are pure and take the facts as arguments; the loaders are
 * thin. Read scope still decides what is listed at all (`DocumentScope`);
 * this only describes what is already visible.
 */

import { and, asc, eq, inArray } from "drizzle-orm";

import { category, document, documentVersions } from "@launchstack/store/schema";
import { db } from "~/server/db";
import {
    documentGrants,
    documentSettings,
    folderGrants,
    folderSettings,
    users,
} from "~/server/db/schema";
import {
    grantLevelRank,
    isGrantLevel,
    isPrincipalType,
    type GrantLevel,
    type PrincipalType,
} from "~/lib/authz/permissions";
import { folderAncestors, normalizeFolderPath } from "~/lib/folders/path";

import { principalNames } from "./grants";
import {
    documentAccessFrom,
    folderAccessFrom,
    canDeleteAtLevel,
    levelAtLeast,
    type AccessSubject,
    type AudienceKind,
    type FolderFact,
    type GrantFact,
    type ItemAccess,
    type OwnerView,
} from "./item-access";

// ---------------------------------------------------------------------------
// The view the client gets
// ---------------------------------------------------------------------------

/** Someone who has an item — a face on its row, or a name in a share answer. */
export interface SharePrincipalView {
    principalType: PrincipalType;
    principalId: string;
    /** A person's name, a group's, or a role's label. */
    name: string;
    /** For a person: their auth subject id, so the client can draw their photo. */
    authUserId: string | null;
    level: GrantLevel;
}

/** Who shared a document with the caller. */
export interface SharerView {
    authUserId: string;
    name: string;
}

/** How many faces a row carries; `peopleCount` says how many there are in all. */
export const MAX_ROW_PEOPLE = 3;

/** One item's access as the caller's rail draws and gates it. */
export interface AccessView {
    /** `workspace` — everyone; `shared` — specific people; `private` — only the caller. */
    audience: AudienceKind;
    /** True when the item sets its own audience; false when it inherits one. */
    ownAudience: boolean;
    /** The restricted folder that governs it, or null. */
    governingPath: string | null;
    /** How many principals the governing grants name (people, groups, roles). */
    principalCount: number;
    /** May add to it (a folder), or rename, move, replace, delete it. */
    canEdit: boolean;
    /** May change who has access — and, for a folder, rename, move or delete it. */
    canManage: boolean;
    /**
     * Who has it besides the caller, at most `MAX_ROW_PEOPLE` — people, then
     * groups, then roles, each by name. Absent when it is workspace-wide or
     * nobody else was added to it.
     */
    people?: SharePrincipalView[];
    /** How many principals `people` was cut from. Absent with `people`. */
    peopleCount?: number;
}

export function accessViewOf(access: ItemAccess): AccessView {
    return {
        audience: access.audience,
        ownAudience: access.ownAudience,
        governingPath: access.governingPath,
        principalCount: access.principalCount,
        canEdit: levelAtLeast(access.level, "edit"),
        canManage: levelAtLeast(access.level, "manage"),
    };
}

// ---------------------------------------------------------------------------
// Facts and the pure classifiers
// ---------------------------------------------------------------------------

export interface FolderAccessFacts {
    /** `category.id` by normalized path. The first row wins, as in `loadFolderLineage`. */
    readonly idByPath: ReadonlyMap<string, number>;
    readonly restrictedIds: ReadonlySet<number>;
    readonly grantsByFolder: ReadonlyMap<number, readonly GrantFact[]>;
}

export interface DocumentAccessFacts {
    readonly restrictedIds: ReadonlySet<number>;
    readonly grantsByDocument: ReadonlyMap<number, readonly GrantFact[]>;
}

/** A folder and its ancestors, deepest first — the shape `loadFolderLineage` reads from the database. */
export function lineageFrom(rawPath: string, facts: FolderAccessFacts): FolderFact[] {
    const path = normalizeFolderPath(rawPath);
    return [path, ...folderAncestors(path).reverse()].map(p => {
        const categoryId = facts.idByPath.get(p) ?? null;
        return {
            path: p,
            categoryId,
            restricted: categoryId !== null && facts.restrictedIds.has(categoryId),
            grants: categoryId === null ? [] : (facts.grantsByFolder.get(categoryId) ?? []),
        };
    });
}

/** Access to every folder in `paths`, keyed by normalized path. */
export function classifyFolders(
    paths: Iterable<string>,
    facts: FolderAccessFacts,
    subject: AccessSubject
): Map<string, ItemAccess> {
    const out = new Map<string, ItemAccess>();
    for (const raw of paths) {
        const path = normalizeFolderPath(raw);
        if (!out.has(path)) out.set(path, folderAccessFrom(lineageFrom(path, facts), subject));
    }
    return out;
}

/** Access to every document, each folder's access worked out once. */
export function classifyDocuments(
    docs: Iterable<{ id: number; category: string | null }>,
    documentFacts: DocumentAccessFacts,
    folderFacts: FolderAccessFacts,
    subject: AccessSubject
): Map<number, ItemAccess> {
    const folders = new Map<string, ItemAccess>();
    const out = new Map<number, ItemAccess>();
    for (const doc of docs) {
        const path = normalizeFolderPath(doc.category);
        let folder = folders.get(path);
        if (!folder) {
            folder = folderAccessFrom(lineageFrom(path, folderFacts), subject);
            folders.set(path, folder);
        }
        out.set(
            doc.id,
            documentAccessFrom(
                {
                    restricted: documentFacts.restrictedIds.has(doc.id),
                    grants: documentFacts.grantsByDocument.get(doc.id) ?? [],
                },
                folder,
                subject
            )
        );
    }
    return out;
}

// ---------------------------------------------------------------------------
// Who has it — the faces on a row, and who shared it
// ---------------------------------------------------------------------------

/**
 * Names for the faces and the sharers. `principals` is `principalNames`'
 * map (`type:id` → name, `auth:user:<id>` → auth subject id); `sharers` maps
 * an auth user id to the person's name.
 */
export interface ShareNames {
    readonly principals: ReadonlyMap<string, string>;
    readonly sharers: ReadonlyMap<string, string>;
}

/** What one `loadShareNames` call has to cover. */
export interface ShareNameNeeds {
    readonly grants: GrantFact[];
    readonly sharers: Set<string>;
}

export const noShareNameNeeds = (): ShareNameNeeds => ({ grants: [], sharers: new Set() });

const keyOf = (g: { principalType: string; principalId: string }) =>
    `${g.principalType}:${g.principalId}`;

const PRINCIPAL_ORDER: Record<PrincipalType, number> = { user: 0, group: 1, role: 2 };

/** One principal as a row or a share answer names it; null for a type or level the rules don't know. */
export function sharePrincipalView(
    grant: { principalType: string; principalId: string; level: string },
    names: ReadonlyMap<string, string>
): SharePrincipalView | null {
    if (!isPrincipalType(grant.principalType) || !isGrantLevel(grant.level)) return null;
    const key = keyOf(grant);
    return {
        principalType: grant.principalType,
        principalId: grant.principalId,
        name: names.get(key) ?? grant.principalId,
        authUserId: names.get(`auth:${key}`) ?? null,
        level: grant.level,
    };
}

/** People, then groups, then roles, each by name. */
export function sortSharePrincipals<T extends SharePrincipalView>(views: readonly T[]): T[] {
    return [...views].sort(
        (a, b) =>
            PRINCIPAL_ORDER[a.principalType] - PRINCIPAL_ORDER[b.principalType] ||
            a.name.localeCompare(b.name)
    );
}

/**
 * The grants whose principals a folder's row shows: its own, when its own
 * restriction is what governs it. An inheriting or workspace-wide folder
 * shows none.
 */
export function folderPeopleGrants(
    path: string,
    access: ItemAccess,
    facts: FolderAccessFacts
): readonly GrantFact[] {
    if (!access.ownAudience || access.audience === "workspace") return [];
    const id = facts.idByPath.get(normalizeFolderPath(path));
    return id === undefined ? [] : (facts.grantsByFolder.get(id) ?? []);
}

/**
 * The grants whose principals a document's row shows: its own, unless it is
 * workspace-wide. A restricted document is never workspace-wide; an
 * unrestricted one is exactly when its folder is (`documentAccessFrom`), so
 * this is "a restricted document's grants, or the people added to a file in
 * a restricted folder".
 */
export function documentPeopleGrants(
    id: number,
    access: ItemAccess,
    facts: DocumentAccessFacts
): readonly GrantFact[] {
    if (access.audience === "workspace") return [];
    return facts.grantsByDocument.get(id) ?? [];
}

/**
 * A grant someone gave themselves — the `manage` grant an uploader gets on a
 * file they add to a folder (`ownership.ts`). It says who added the file, not
 * who it was shared with, so a file's row leaves it out: otherwise every file
 * in a shared folder would wear its uploader's face. `names` maps
 * `auth:user:<pk>` to the person's auth id (`principalNames`).
 */
export function isSelfGrant(grant: GrantFact, names: ReadonlyMap<string, string>): boolean {
    if (grant.principalType !== "user" || !grant.grantedBy) return false;
    return names.get(`auth:user:${grant.principalId}`) === grant.grantedBy;
}

function withoutCaller(grants: readonly GrantFact[], subject: AccessSubject): GrantFact[] {
    const me = `user:${subject.userPk}`;
    return grants.filter(g => keyOf(g) !== me);
}

/**
 * The faces for `grants`, the caller's own grant left out: the first
 * `MAX_ROW_PEOPLE` and how many there are. Null when nobody is left.
 */
export function peopleOf(
    grants: readonly GrantFact[],
    subject: AccessSubject,
    names: ReadonlyMap<string, string>
): { people: SharePrincipalView[]; peopleCount: number } | null {
    const byKey = new Map<string, SharePrincipalView>();
    for (const grant of withoutCaller(grants, subject)) {
        const view = sharePrincipalView(grant, names);
        if (!view) continue;
        const key = keyOf(view);
        const seen = byKey.get(key);
        if (!seen || grantLevelRank(view.level) > grantLevelRank(seen.level)) byKey.set(key, view);
    }
    if (byKey.size === 0) return null;
    const sorted = sortSharePrincipals([...byKey.values()]);
    return { people: sorted.slice(0, MAX_ROW_PEOPLE), peopleCount: sorted.length };
}

/** Who shared the document with the caller, when it was someone else. */
export function sharedByOf(
    access: ItemAccess,
    callerAuthUserId: string,
    sharers: ReadonlyMap<string, string>
): SharerView | null {
    if (!access.grantedBy || access.grantedBy === callerAuthUserId) return null;
    const name = sharers.get(access.grantedBy);
    return name === undefined ? null : { authUserId: access.grantedBy, name };
}

/** Adds what the folders' faces need named to `into`. */
export function folderShareNameNeeds(
    items: ReadonlyMap<string, ItemAccess>,
    facts: FolderAccessFacts,
    subject: AccessSubject,
    into: ShareNameNeeds = noShareNameNeeds()
): ShareNameNeeds {
    for (const [path, access] of items) {
        into.grants.push(...withoutCaller(folderPeopleGrants(path, access, facts), subject));
    }
    return into;
}

/** Adds what the documents' faces and sharers need named to `into`. */
export function documentShareNameNeeds(
    items: ReadonlyMap<number, ItemAccess>,
    facts: DocumentAccessFacts,
    subject: AccessSubject,
    callerAuthUserId: string,
    into: ShareNameNeeds = noShareNameNeeds()
): ShareNameNeeds {
    for (const [id, access] of items) {
        into.grants.push(...withoutCaller(documentPeopleGrants(id, access, facts), subject));
        if (access.grantedBy && access.grantedBy !== callerAuthUserId) {
            into.sharers.add(access.grantedBy);
        }
    }
    return into;
}

function withPeople<T extends Pick<AccessView, "people" | "peopleCount">>(
    view: T,
    people: ReturnType<typeof peopleOf>
): T {
    return people ? { ...view, people: people.people, peopleCount: people.peopleCount } : view;
}

/** Each folder's view, with its faces — what `/api/folders` answers with. */
export function folderAccessViews(
    items: ReadonlyMap<string, ItemAccess>,
    facts: FolderAccessFacts,
    subject: AccessSubject,
    names: ShareNames
): Map<string, AccessView> {
    const out = new Map<string, AccessView>();
    for (const [path, access] of items) {
        const people = peopleOf(folderPeopleGrants(path, access, facts), subject, names.principals);
        out.set(path, withPeople<AccessView>(accessViewOf(access), people));
    }
    return out;
}

/** Each document's view, with its faces and its sharer — what the documents list answers with. */
export function documentAccessViews(
    items: ReadonlyMap<number, ItemAccess>,
    facts: DocumentAccessFacts,
    subject: AccessSubject,
    callerAuthUserId: string,
    names: ShareNames
): Map<number, DocumentAccessView> {
    const out = new Map<number, DocumentAccessView>();
    for (const [id, access] of items) {
        const { audience, ownAudience, principalCount, canEdit, canManage } = accessViewOf(access);
        const shared = documentPeopleGrants(id, access, facts).filter(
            grant => !isSelfGrant(grant, names.principals)
        );
        const people = peopleOf(shared, subject, names.principals);
        out.set(
            id,
            withPeople<DocumentAccessView>(
                {
                    audience,
                    ownAudience,
                    principalCount,
                    canEdit,
                    canManage,
                    canDelete: canDeleteAtLevel(access.level, subject.permissions),
                    reachIn: access.reachIn,
                    sharedBy: sharedByOf(access, callerAuthUserId, names.sharers),
                },
                people
            )
        );
    }
    return out;
}

// ---------------------------------------------------------------------------
// Loaders — one read per table, whole workspace
// ---------------------------------------------------------------------------

/** Every name `needs` asks for, in one round trip; nothing is read when nothing is needed. */
export async function loadShareNames(
    companyId: bigint,
    needs: ShareNameNeeds
): Promise<ShareNames> {
    const sharerIds = [...needs.sharers];
    const [principals, sharerRows] = await Promise.all([
        needs.grants.length === 0
            ? Promise.resolve(new Map<string, string>())
            : principalNames(companyId, needs.grants),
        sharerIds.length === 0
            ? Promise.resolve([])
            : db
                  .select({ authUserId: users.userId, name: users.name })
                  .from(users)
                  .where(inArray(users.userId, sharerIds)),
    ]);
    return {
        principals,
        sharers: new Map(sharerRows.map(row => [row.authUserId, row.name])),
    };
}

function groupGrants<K extends string>(
    rows: readonly (GrantFact & Record<K, bigint>)[],
    key: K
): Map<number, GrantFact[]> {
    const out = new Map<number, GrantFact[]>();
    for (const row of rows) {
        const id = Number(row[key]);
        const grant: GrantFact = {
            principalType: row.principalType,
            principalId: row.principalId,
            level: row.level,
            grantedBy: row.grantedBy ?? null,
        };
        const list = out.get(id);
        if (list) list.push(grant);
        else out.set(id, [grant]);
    }
    return out;
}

/**
 * Every folder fact of the workspace. Callers that already read the folder
 * rows and restricted settings (`listVisibleFolders`) pass them in, so only
 * the grants are read here.
 */
export async function loadFolderAccessFacts(
    companyId: bigint,
    known?: Pick<FolderAccessFacts, "idByPath" | "restrictedIds">
): Promise<FolderAccessFacts> {
    const [rows, restricted, grants] = await Promise.all([
        known
            ? Promise.resolve(null)
            : db
                  .select({ id: category.id, name: category.name })
                  .from(category)
                  .where(eq(category.companyId, companyId))
                  .orderBy(asc(category.id)),
        known
            ? Promise.resolve(null)
            : db
                  .select({ categoryId: folderSettings.categoryId })
                  .from(folderSettings)
                  .where(
                      and(
                          eq(folderSettings.companyId, companyId),
                          eq(folderSettings.visibility, "restricted")
                      )
                  ),
        db
            .select({
                categoryId: folderGrants.categoryId,
                principalType: folderGrants.principalType,
                principalId: folderGrants.principalId,
                level: folderGrants.level,
                grantedBy: folderGrants.grantedBy,
            })
            .from(folderGrants)
            .where(eq(folderGrants.companyId, companyId)),
    ]);

    let idByPath = known?.idByPath;
    if (!idByPath) {
        const map = new Map<string, number>();
        for (const row of rows ?? []) {
            const path = normalizeFolderPath(row.name);
            if (!map.has(path)) map.set(path, Number(row.id));
        }
        idByPath = map;
    }
    const restrictedIds =
        known?.restrictedIds ?? new Set((restricted ?? []).map(r => Number(r.categoryId)));
    return { idByPath, restrictedIds, grantsByFolder: groupGrants(grants, "categoryId") };
}

export async function loadDocumentAccessFacts(companyId: bigint): Promise<DocumentAccessFacts> {
    const [restricted, grants] = await Promise.all([
        db
            .select({ documentId: documentSettings.documentId })
            .from(documentSettings)
            .where(
                and(
                    eq(documentSettings.companyId, companyId),
                    eq(documentSettings.restricted, true)
                )
            ),
        db
            .select({
                documentId: documentGrants.documentId,
                principalType: documentGrants.principalType,
                principalId: documentGrants.principalId,
                level: documentGrants.level,
                grantedBy: documentGrants.grantedBy,
            })
            .from(documentGrants)
            .where(eq(documentGrants.companyId, companyId)),
    ]);
    return {
        restrictedIds: new Set(restricted.map(r => Number(r.documentId))),
        grantsByDocument: groupGrants(grants, "documentId"),
    };
}

/**
 * Who added each document: the uploader of its first version, when that is a
 * person (connectors and older rows record none). One read for the workspace.
 */
export async function loadDocumentOwners(companyId: bigint): Promise<Map<number, OwnerView>> {
    const rows = await db
        .selectDistinctOn([documentVersions.documentId], {
            documentId: documentVersions.documentId,
            authUserId: users.userId,
            name: users.name,
        })
        .from(documentVersions)
        .innerJoin(document, eq(document.id, documentVersions.documentId))
        .leftJoin(users, eq(users.userId, documentVersions.uploadedBy))
        .where(eq(document.companyId, companyId))
        .orderBy(documentVersions.documentId, asc(documentVersions.versionNumber));
    const out = new Map<number, OwnerView>();
    for (const row of rows) {
        if (row.authUserId && row.name) {
            out.set(Number(row.documentId), { authUserId: row.authUserId, name: row.name });
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// The documents list
// ---------------------------------------------------------------------------

/** A document's access as the list carries it — no governing path; a file's own rail row needs none. */
export type DocumentAccessView = Pick<
    AccessView,
    | "audience"
    | "ownAudience"
    | "principalCount"
    | "canEdit"
    | "canManage"
    | "people"
    | "peopleCount"
> & {
    /** May delete it: manages it, or can edit it and holds `documents.delete`. */
    canDelete: boolean;
    /** Shared with the caller on its own: they see this file, not the folder it is in. */
    reachIn?: boolean;
    /** Who shared it with the caller, when someone else did and their access rests on it. */
    sharedBy?: SharerView | null;
};

/** What the documents list adds to each row it already returns. */
export interface DescribedDocuments {
    /** Keyed by document id. */
    access: Map<number, DocumentAccessView>;
    /** Who added it, when a person did. */
    addedBy: Map<number, OwnerView>;
}

export async function describeDocumentAccess(
    companyId: bigint,
    subject: AccessSubject,
    docs: readonly { id: number; category: string | null }[],
    /** The caller's auth user id: a file they shared themselves names no sharer. */
    callerAuthUserId: string
): Promise<DescribedDocuments> {
    if (docs.length === 0) return { access: new Map(), addedBy: new Map() };
    const [folderFacts, documentFacts, addedBy] = await Promise.all([
        loadFolderAccessFacts(companyId),
        loadDocumentAccessFacts(companyId),
        loadDocumentOwners(companyId),
    ]);
    const items = classifyDocuments(docs, documentFacts, folderFacts, subject);
    const names = await loadShareNames(
        companyId,
        documentShareNameNeeds(items, documentFacts, subject, callerAuthUserId)
    );
    const access = documentAccessViews(items, documentFacts, subject, callerAuthUserId, names);
    return { access, addedBy };
}
