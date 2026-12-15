/**
 * The rail's Workspace / Shared / Private sections, worked out for a whole
 * list from one read of the facts (ADR-014 §6). Pure: the same rules as the
 * per-item checks (`folderAccessFrom`, `documentAccessFrom`), so a label can
 * never promise what a write path then refuses.
 */

import { builtinRolePermissions, type Permission } from "~/lib/authz/permissions";
import type { AccessSubject, GrantFact } from "~/server/workspace/item-access";
import {
    accessViewOf,
    classifyDocuments,
    classifyFolders,
    documentAccessViews,
    documentShareNameNeeds,
    folderAccessViews,
    folderShareNameNeeds,
    lineageFrom,
    type DocumentAccessFacts,
    type FolderAccessFacts,
    type ShareNames,
} from "~/server/workspace/source-access";

function subject(role: string, userPk = "7", groups: string[] = []): AccessSubject {
    return {
        userPk,
        role,
        groupIds: new Set(groups),
        permissions: builtinRolePermissions(role) ?? new Set<Permission>(),
    };
}

const grant = (type: string, id: string, level = "view"): GrantFact => ({
    principalType: type,
    principalId: id,
    level,
});

/**
 * Sales           workspace-wide
 * Sales/Leads     a subfolder Ada (7) made: inherits, she manages it
 * Mine            private to Ada
 * Mine/Drafts     inherits Mine
 * Board           restricted: Ada can view, the Finance group can edit
 * Board/Minutes   restricted on its own, to Bob (9) only
 */
const FOLDERS: FolderAccessFacts = {
    idByPath: new Map([
        ["Sales", 1],
        ["Sales/Leads", 2],
        ["Mine", 3],
        ["Mine/Drafts", 4],
        ["Board", 5],
        ["Board/Minutes", 6],
    ]),
    restrictedIds: new Set([3, 5, 6]),
    grantsByFolder: new Map([
        [2, [grant("user", "7", "manage")]],
        [3, [grant("user", "7", "manage")]],
        [5, [grant("user", "7", "view"), grant("group", "g-fin", "edit")]],
        [6, [grant("user", "9", "manage")]],
    ]),
};

describe("lineageFrom", () => {
    it("reads a folder and its ancestors deepest first, like loadFolderLineage", () => {
        expect(lineageFrom("Mine/Drafts", FOLDERS).map(f => [f.path, f.restricted])).toEqual([
            ["Mine/Drafts", false],
            ["Mine", true],
        ]);
    });

    it("treats a folder with no row (only implied by its files) as unrestricted", () => {
        expect(lineageFrom("Imported/2026", FOLDERS)).toEqual([
            { path: "Imported/2026", categoryId: null, restricted: false, grants: [] },
            { path: "Imported", categoryId: null, restricted: false, grants: [] },
        ]);
    });
});

describe("classifyFolders — the caller's view of every folder at once", () => {
    const ada = subject("member", "7");
    const views = new Map(
        [...classifyFolders(FOLDERS.idByPath.keys(), FOLDERS, ada)].map(([path, access]) => [
            path,
            accessViewOf(access),
        ])
    );

    it("puts a workspace-wide folder under Workspace, editable by a member", () => {
        expect(views.get("Sales")).toEqual({
            audience: "workspace",
            ownAudience: false,
            governingPath: null,
            principalCount: 0,
            canEdit: true,
            canManage: false,
        });
    });

    it("lets the creator of a workspace subfolder manage it", () => {
        expect(views.get("Sales/Leads")).toMatchObject({
            audience: "workspace",
            canEdit: true,
            canManage: true,
        });
    });

    it("puts a folder only Ada can see under Private, and its child with it", () => {
        expect(views.get("Mine")).toMatchObject({
            audience: "private",
            ownAudience: true,
            governingPath: "Mine",
            canManage: true,
        });
        expect(views.get("Mine/Drafts")).toMatchObject({
            audience: "private",
            ownAudience: false,
            governingPath: "Mine",
        });
    });

    it("puts a folder shared with Ada under Shared, at the level she was given", () => {
        expect(views.get("Board")).toMatchObject({
            audience: "shared",
            ownAudience: true,
            principalCount: 2,
            canEdit: false,
            canManage: false,
        });
    });

    it("lets a group grant raise a member to edit", () => {
        const fin = accessViewOf(
            classifyFolders(["Board"], FOLDERS, subject("member", "8", ["g-fin"])).get("Board")!
        );
        expect(fin).toMatchObject({ audience: "shared", canEdit: true });
    });

    it("gives an Admin nothing past a restriction (no bypass)", () => {
        const admin = classifyFolders(["Mine"], FOLDERS, subject("admin", "1")).get("Mine")!;
        expect(admin.visible).toBe(false);
        expect(accessViewOf(admin)).toMatchObject({ canEdit: false, canManage: false });
    });

    it("answers a nested restriction from the nearest one, not the parent's", () => {
        const bob = classifyFolders(["Board/Minutes"], FOLDERS, subject("member", "9"));
        expect(accessViewOf(bob.get("Board/Minutes")!)).toMatchObject({
            audience: "private",
            ownAudience: true,
            governingPath: "Board/Minutes",
            canManage: true,
        });
    });
});

describe("classifyDocuments — loose files and filed ones", () => {
    const DOCS: DocumentAccessFacts = {
        restrictedIds: new Set([10, 11]),
        grantsByDocument: new Map([
            // Ada's new loose file: private to her.
            [10, [grant("user", "7", "manage")]],
            // A loose file Ada shared with Bob.
            [11, [grant("user", "7", "manage"), grant("user", "9", "view")]],
            // A file in Sales Ada uploaded: inherits, with her manage grant.
            [12, [grant("user", "7", "manage")]],
        ]),
    };
    const docs = [
        { id: 10, category: "Unfiled" },
        { id: 11, category: null },
        { id: 12, category: "Sales" },
        { id: 13, category: "Unfiled" },
        { id: 14, category: "Mine/Drafts" },
    ];

    it("sorts each file into its section from the caller's point of view", () => {
        const ada = classifyDocuments(docs, DOCS, FOLDERS, subject("member", "7"));
        const audience = (id: number) => ada.get(id)?.audience;
        expect(audience(10)).toBe("private");
        expect(audience(11)).toBe("shared");
        expect(audience(12)).toBe("workspace");
        // A legacy loose file, from before private-by-default: still everyone's.
        expect(audience(13)).toBe("workspace");
        expect(audience(14)).toBe("private");
    });

    it("says which files set their own audience and which inherit", () => {
        const ada = classifyDocuments(docs, DOCS, FOLDERS, subject("member", "7"));
        expect(ada.get(10)?.ownAudience).toBe(true);
        expect(ada.get(12)?.ownAudience).toBe(false);
        expect(ada.get(14)).toMatchObject({ ownAudience: false, governingPath: "Mine" });
    });

    it("gives a file grant's level on top of the folder's, never visibility on its own", () => {
        const ada = classifyDocuments(docs, DOCS, FOLDERS, subject("member", "7"));
        expect(accessViewOf(ada.get(12)!)).toMatchObject({ canEdit: true, canManage: true });
    });

    it("shows Bob a file shared with him as Shared and view-only", () => {
        const bob = classifyDocuments(docs, DOCS, FOLDERS, subject("member", "9"));
        expect(accessViewOf(bob.get(11)!)).toMatchObject({
            audience: "shared",
            canEdit: false,
            canManage: false,
        });
        expect(bob.get(10)?.visible).toBe(false);
    });
});

describe("the faces on a row, and who shared it", () => {
    const g = (type: string, id: string, level = "view", grantedBy = "auth-ada"): GrantFact => ({
        principalType: type,
        principalId: id,
        level,
        grantedBy,
    });

    /**
     * Team      restricted: Ada (manage) + Zoe, Bob, Cy, the Design group, Admins
     * Team/Sub  inherits Team
     * Open      workspace-wide, with a grant to Bob
     * Launch    private to Ada
     */
    const folders: FolderAccessFacts = {
        idByPath: new Map([
            ["Team", 1],
            ["Team/Sub", 2],
            ["Open", 3],
            ["Launch", 4],
        ]),
        restrictedIds: new Set([1, 4]),
        grantsByFolder: new Map([
            [
                1,
                [
                    g("user", "7", "manage"),
                    g("role", "admin"),
                    g("group", "g-design", "edit"),
                    g("user", "12"),
                    g("user", "9", "edit"),
                    g("user", "10"),
                ],
            ],
            [3, [g("user", "9", "manage")]],
            [4, [g("user", "7", "manage")]],
        ]),
    };
    const names: ShareNames = {
        principals: new Map([
            ["user:7", "Ada"],
            ["auth:user:7", "auth-ada"],
            ["user:9", "Bob"],
            ["auth:user:9", "auth-bob"],
            ["user:10", "Cy"],
            ["auth:user:10", "auth-cy"],
            ["user:12", "Zoe"],
            ["auth:user:12", "auth-zoe"],
            ["group:g-design", "Design"],
            ["role:admin", "Admin"],
        ]),
        sharers: new Map([
            ["auth-ada", "Ada"],
            ["auth-bob", "Bob"],
        ]),
    };
    const ada = subject("member", "7");
    const bob = subject("member", "9");

    it("shows a folder's own people, the caller left out, people before groups before roles", () => {
        const items = classifyFolders(folders.idByPath.keys(), folders, ada);
        const views = folderAccessViews(items, folders, ada, names);
        const team = views.get("Team")!;
        expect(team.people?.map(p => p.name)).toEqual(["Bob", "Cy", "Zoe"]);
        expect(team.peopleCount).toBe(5);
        expect(team.people?.[0]).toEqual({
            principalType: "user",
            principalId: "9",
            name: "Bob",
            authUserId: "auth-bob",
            level: "edit",
        });
        // An inheriting folder, a workspace-wide one, and one only Ada has: no faces.
        for (const path of ["Team/Sub", "Open", "Launch"]) {
            expect(views.get(path)).not.toHaveProperty("people");
            expect(views.get(path)).not.toHaveProperty("peopleCount");
        }
    });

    it("orders groups before roles once the people run out", () => {
        const two: FolderAccessFacts = {
            ...folders,
            grantsByFolder: new Map([
                [1, [g("user", "7", "manage"), g("role", "admin"), g("group", "g-design")]],
            ]),
        };
        const views = folderAccessViews(classifyFolders(["Team"], two, ada), two, ada, names);
        expect(views.get("Team")?.people?.map(p => p.name)).toEqual(["Design", "Admin"]);
        expect(views.get("Team")?.peopleCount).toBe(2);
    });

    it("asks for the names it shows and no others", () => {
        const items = classifyFolders(folders.idByPath.keys(), folders, ada);
        const needs = folderShareNameNeeds(items, folders, ada);
        expect(needs.grants.map(x => `${x.principalType}:${x.principalId}`).sort()).toEqual([
            "group:g-design",
            "role:admin",
            "user:10",
            "user:12",
            "user:9",
        ]);
        expect(needs.sharers.size).toBe(0);
    });

    const docs: DocumentAccessFacts = {
        restrictedIds: new Set([21]),
        grantsByDocument: new Map([
            // In Launch: Ada added Bob and Cy to this one file.
            [20, [g("user", "7", "manage"), g("user", "9"), g("user", "10")]],
            // Restricted, loose: Ada shared it with Bob.
            [21, [g("user", "7", "manage"), g("user", "9")]],
            // In Open: a grant to Cy only raises his level.
            [22, [g("user", "10", "edit")]],
            // In Launch, nobody added: private to Ada.
            [23, [g("user", "7", "manage")]],
            // Bob's own file in Team, which he shared himself with Cy.
            [24, [g("user", "9", "manage", "auth-bob"), g("user", "10", "view", "auth-bob")]],
            // Zoe uploaded this one to Team and shared it with nobody.
            [25, [g("user", "12", "manage", "auth-zoe")]],
        ]),
    };
    const rows = [
        { id: 20, category: "Launch" },
        { id: 21, category: "Unfiled" },
        { id: 22, category: "Open" },
        { id: 23, category: "Launch" },
        { id: 24, category: "Team" },
        { id: 25, category: "Team" },
    ];

    it("gives the owner of a shared file the faces of the people added to it", () => {
        const items = classifyDocuments(rows, docs, folders, ada);
        const views = documentAccessViews(items, docs, ada, "auth-ada", names);
        expect(views.get(20)).toMatchObject({
            audience: "shared",
            principalCount: 3,
            peopleCount: 2,
            reachIn: false,
            sharedBy: null,
        });
        expect(views.get(20)?.people?.map(p => p.name)).toEqual(["Bob", "Cy"]);
        expect(views.get(21)?.people?.map(p => p.name)).toEqual(["Bob"]);
        // Ada shared it herself: no "from".
        expect(views.get(21)?.sharedBy).toBeNull();
        // Workspace-wide, and private to Ada: no faces.
        expect(views.get(22)).not.toHaveProperty("people");
        expect(views.get(23)).not.toHaveProperty("people");
        expect(views.get(23)).toMatchObject({ audience: "private", sharedBy: null });
    });

    it("tells a recipient who shared a file with them, never naming themselves", () => {
        const items = classifyDocuments(rows, docs, folders, bob);
        const views = documentAccessViews(items, docs, bob, "auth-bob", names);
        // Reached into Ada's private folder.
        expect(views.get(20)).toMatchObject({
            reachIn: true,
            sharedBy: { authUserId: "auth-ada", name: "Ada" },
            peopleCount: 1,
        });
        // Ada is the "from"; her own manage grant is not a face.
        expect(views.get(20)?.people?.map(p => p.name)).toEqual(["Cy"]);
        expect(views.get(21)).toMatchObject({
            reachIn: false,
            sharedBy: { authUserId: "auth-ada", name: "Ada" },
        });
        // The file Bob shared himself names no sharer.
        expect(views.get(24)).toMatchObject({ sharedBy: null, reachIn: false });

        const needs = documentShareNameNeeds(items, docs, bob, "auth-bob");
        expect([...needs.sharers]).toEqual(["auth-ada"]);
    });

    it("never shows an uploader's own grant as a face, so files in a shared folder stay bare", () => {
        const items = classifyDocuments(rows, docs, folders, ada);
        const views = documentAccessViews(items, docs, ada, "auth-ada", names);
        // Zoe's upload: only her own grant, so nothing of its own to show.
        expect(views.get(25)).not.toHaveProperty("people");
        // Bob's upload he shared with Cy: Cy, not Bob.
        expect(views.get(24)?.people?.map(p => p.name)).toEqual(["Cy"]);
        expect(views.get(24)?.peopleCount).toBe(1);
    });

    it("leaves a sharer out when their name can't be found", () => {
        const items = classifyDocuments(rows, docs, folders, bob);
        const views = documentAccessViews(items, docs, bob, "auth-bob", {
            ...names,
            sharers: new Map(),
        });
        expect(views.get(20)?.sharedBy).toBeNull();
    });
});
