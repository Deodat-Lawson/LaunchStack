/**
 * The row's share box sends only what changes — add these people, put that
 * level back, take this one away — and everyone else keeps their grant. The
 * planner turns that into grant writes without touching a database.
 */

import type { GrantLevel } from "~/lib/authz/permissions";
import {
    grantsAfter,
    normalizePrincipalRefs,
    planPeopleChange,
    type GrantInput,
    type GrantRow,
} from "~/server/workspace/grants";

const row = (id: number, principalId: string, level: string, principalType = "user"): GrantRow => ({
    id,
    principalType,
    principalId,
    level,
});

const grant = (
    principalId: string,
    level: GrantLevel,
    principalType: "user" | "group" | "role" = "user"
): GrantInput => ({
    principalType,
    principalId,
    level,
});

/** Ada manages it, Ben views it. */
const EXISTING = [row(1, "7", "manage"), row(2, "8", "view")];

describe("planPeopleChange", () => {
    it("adds someone who has no grant, leaving everyone else as they are", () => {
        const plan = planPeopleChange(EXISTING, { add: [grant("9", "view")] });
        expect(plan).toEqual({
            added: [grant("9", "view")],
            changed: [],
            removed: [],
            raised: [],
        });
    });

    it("raises someone who already has a lower level, and says from what", () => {
        const plan = planPeopleChange(EXISTING, { add: [grant("8", "edit"), grant("9", "view")] });
        const raise = { id: 2, principalType: "user", principalId: "8", from: "view", to: "edit" };
        expect(plan.added).toEqual([grant("9", "view")]);
        expect(plan.changed).toEqual([raise]);
        expect(plan.raised).toEqual([raise]);
        expect(plan.removed).toEqual([]);
    });

    it("never lowers anyone by adding them again", () => {
        const plan = planPeopleChange(EXISTING, {
            add: [grant("7", "view"), grant("8", "view")],
        });
        expect(plan).toEqual({ added: [], changed: [], removed: [], raised: [] });
    });

    it("keeps the highest level when the same person is added twice", () => {
        const plan = planPeopleChange(EXISTING, {
            add: [grant("9", "edit"), grant("9", "view")],
        });
        expect(plan.added).toEqual([grant("9", "edit")]);
    });

    it("puts a raised level back with set (Undo), even downwards, and does not call it a raise", () => {
        const raised = [row(1, "7", "manage"), row(2, "8", "edit")];
        const plan = planPeopleChange(raised, { set: [grant("8", "view")] });
        expect(plan.changed).toEqual([
            { id: 2, principalType: "user", principalId: "8", from: "edit", to: "view" },
        ]);
        expect(plan.raised).toEqual([]);
        expect(plan.added).toEqual([]);
    });

    it("ignores set for someone who has no grant", () => {
        const plan = planPeopleChange(EXISTING, { set: [grant("9", "edit")] });
        expect(plan).toEqual({ added: [], changed: [], removed: [], raised: [] });
    });

    it("removes only the grants named, and nothing when the person has none", () => {
        const plan = planPeopleChange(EXISTING, {
            remove: [
                { principalType: "user", principalId: "8" },
                { principalType: "group", principalId: "3" },
            ],
        });
        expect(plan.removed).toEqual([row(2, "8", "view")]);
        expect(plan.added).toEqual([]);
        expect(plan.changed).toEqual([]);
    });

    it("removes a former member's grant without asking who they are", () => {
        const plan = planPeopleChange([row(5, "404", "view")], {
            remove: [{ principalType: "user", principalId: "404" }],
        });
        expect(plan.removed).toEqual([row(5, "404", "view")]);
    });

    it("treats a group and a person with the same id as different principals", () => {
        const plan = planPeopleChange(EXISTING, { add: [grant("8", "edit", "group")] });
        expect(plan.added).toEqual([grant("8", "edit", "group")]);
        expect(plan.changed).toEqual([]);
    });
});

describe("grantsAfter", () => {
    it("is the grants an item ends with, for the keep-your-manage-grant check", () => {
        const plan = planPeopleChange(EXISTING, {
            add: [grant("9", "view"), grant("8", "edit")],
            remove: [{ principalType: "user", principalId: "7" }],
        });
        expect(grantsAfter(EXISTING, plan)).toEqual([
            { principalType: "user", principalId: "8", level: "edit" },
            { principalType: "user", principalId: "9", level: "view" },
        ]);
    });
});

describe("normalizePrincipalRefs", () => {
    it("stores role slugs and ids the way grants are written", () => {
        expect(
            normalizePrincipalRefs([
                { principalType: "role", principalId: "Admin" },
                { principalType: "user", principalId: " 8 " },
            ])
        ).toEqual([
            { principalType: "role", principalId: "admin" },
            { principalType: "user", principalId: "8" },
        ]);
    });
});
