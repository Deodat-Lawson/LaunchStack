import {
    browseDirectory,
    directoryFrom,
    entryKey,
    matchDirectory,
    type DirectoryEntry,
} from "../access/principalDirectory";

/**
 * The Share box matches names in memory, from one copy of the directory, so
 * the list shows as you type. These pin the order a person sees.
 */

const user = (id: number, name: string, email: string): DirectoryEntry => ({
    principalType: "user",
    principalId: String(id),
    principalName: name,
    authUserId: `auth-${id}`,
    email,
});

const ENTRIES: DirectoryEntry[] = [
    user(1, "Dev Admin", "admin@launchstack.test"),
    user(2, "Dev Member", "member@launchstack.test"),
    user(3, "Ada Lovelace", "ada@example.test"),
    user(4, "Madeleine Ng", "mng@example.test"),
    { principalType: "group", principalId: "7", principalName: "Design" },
    { principalType: "role", principalId: "admin", principalName: "Admins" },
];

const names = (entries: DirectoryEntry[]) => entries.map(e => e.principalName);
const none = new Set<string>();

describe("matchDirectory", () => {
    it("matches nothing until something is typed", () => {
        expect(matchDirectory(ENTRIES, "", none)).toEqual([]);
        expect(matchDirectory(ENTRIES, "   ", none)).toEqual([]);
    });

    it("puts people who match at a word start first, then groups and roles, then anywhere", () => {
        // "ad": Ada (name start), Dev Admin (word start), Admins (role, name start), Madeleine (inside).
        expect(names(matchDirectory(ENTRIES, "ad", none))).toEqual([
            "Ada Lovelace",
            "Dev Admin",
            "Admins",
            "Madeleine Ng",
        ]);
    });

    it("never lets a role that starts with the query beat a person it names: Enter picks the person", () => {
        const entries: DirectoryEntry[] = [
            { principalType: "role", principalId: "admin", principalName: "Admin" },
            user(2, "Dev Admin", "admin@launchstack.test"),
        ];
        expect(names(matchDirectory(entries, "ad", none))[0]).toBe("Dev Admin");
        expect(names(matchDirectory(entries, "admin", none))).toEqual(["Dev Admin", "Admin"]);
    });

    it("matches on email, and ignores case", () => {
        expect(names(matchDirectory(ENTRIES, "MEMBER@", none))).toEqual(["Dev Member"]);
    });

    it("puts people before groups before roles at the same rank", () => {
        expect(names(matchDirectory(ENTRIES, "d", none))).toEqual([
            "Dev Admin",
            "Dev Member",
            "Design",
            "Ada Lovelace",
            "Madeleine Ng",
            "Admins",
        ]);
    });

    it("leaves out whoever already has access or is picked", () => {
        const taken = new Set([entryKey("user", "1"), entryKey("user", "2")]);
        expect(names(matchDirectory(ENTRIES, "dev", taken))).toEqual([]);
    });

    it("stops at the most it was asked for", () => {
        expect(matchDirectory(ENTRIES, "e", none, 2)).toHaveLength(2);
    });
});

describe("browseDirectory", () => {
    it("offers people, then groups, then roles, by name, without what is taken", () => {
        expect(names(browseDirectory(ENTRIES, new Set([entryKey("user", "3")])))).toEqual([
            "Dev Admin",
            "Dev Member",
            "Madeleine Ng",
            "Design",
            "Admins",
        ]);
    });
});

describe("directoryFrom", () => {
    const res = {
        users: [{ id: 1, authUserId: "auth-1", name: "", email: "solo@example.test" }],
        groups: [{ id: 7, name: "Design" }],
        roles: [{ slug: "admin", name: "Admins" }],
    };

    it("names a person without a name by their email", () => {
        expect(directoryFrom(res, 500).entries[0]).toMatchObject({
            principalType: "user",
            principalId: "1",
            principalName: "solo@example.test",
            authUserId: "auth-1",
        });
    });

    it("is complete only when every kind came back under the limit", () => {
        expect(directoryFrom(res, 500).complete).toBe(true);
        expect(directoryFrom(res, 1).complete).toBe(false);
    });
});
