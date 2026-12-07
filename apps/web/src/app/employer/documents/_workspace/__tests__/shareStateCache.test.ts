import type { GrantLevel } from "~/lib/authz/permissions";

import {
    forgetShareStates,
    handOverPicked,
    rebaseShareEdits,
    recallShareState,
    rememberShareState,
    shareChangesNow,
    shareTargetKey,
    startShareChange,
    subscribeShareChanges,
    takeHandOver,
} from "../access/shareStateCache";

const person = (id: string, level: GrantLevel = "view") => ({
    principalType: "user" as const,
    principalId: id,
    level,
});
const OWNER = person("1", "manage");
const ADMIN = person("2");
const MEMBER = person("3");
const VIEWER = person("4");

const levels = (grants: { principalId: string; level: GrantLevel }[]) =>
    grants.map(g => `${g.principalId}:${g.level}`);

describe("rebaseShareEdits", () => {
    it("adds someone picked while it loaded to everyone who really has access (cold open)", () => {
        const result = rebaseShareEdits(
            { general: "restricted", grants: [] },
            { general: "restricted", grants: [VIEWER] },
            { general: "open", grants: [OWNER, ADMIN, MEMBER] }
        );
        expect(levels(result.grants)).toEqual(["1:manage", "2:view", "3:view", "4:view"]);
        // General access was never touched, so it is what the server says.
        expect(result.general).toBe("open");
    });

    it("keeps people the stale copy didn't know about when a level changes", () => {
        const stale = [OWNER, ADMIN, MEMBER];
        const result = rebaseShareEdits(
            { general: "restricted", grants: stale },
            { general: "restricted", grants: [OWNER, ADMIN, { ...MEMBER, level: "edit" }] },
            { general: "restricted", grants: [OWNER, ADMIN, MEMBER, VIEWER] }
        );
        expect(levels(result.grants)).toEqual(["1:manage", "2:view", "3:edit", "4:view"]);
    });

    it("takes off only whoever they took off", () => {
        const result = rebaseShareEdits(
            { general: "restricted", grants: [OWNER, ADMIN] },
            { general: "restricted", grants: [OWNER] },
            { general: "restricted", grants: [OWNER, { ...ADMIN, level: "edit" }, VIEWER] }
        );
        expect(levels(result.grants)).toEqual(["1:manage", "4:view"]);
    });

    it("never lowers someone added who already had more, but raises one added at more", () => {
        const kept = rebaseShareEdits(
            { general: "restricted", grants: [] },
            { general: "restricted", grants: [ADMIN] },
            { general: "restricted", grants: [OWNER, { ...ADMIN, level: "edit" }] }
        );
        expect(levels(kept.grants)).toEqual(["1:manage", "2:edit"]);

        const raised = rebaseShareEdits(
            { general: "restricted", grants: [] },
            { general: "restricted", grants: [{ ...ADMIN, level: "manage" }] },
            { general: "restricted", grants: [OWNER, ADMIN] }
        );
        expect(levels(raised.grants)).toEqual(["1:manage", "2:manage"]);
    });

    it("moves General access only if they moved it", () => {
        const base = { general: "restricted" as const, grants: [OWNER] };
        expect(rebaseShareEdits(base, { general: "open", grants: [OWNER] }, base).general).toBe(
            "open"
        );
        expect(rebaseShareEdits(base, base, { general: "open", grants: [OWNER] }).general).toBe(
            "open"
        );
    });
});

describe("the remembered copies", () => {
    it("are all forgotten after any change of access", () => {
        rememberShareState("document:5", { general: "restricted" });
        rememberShareState("folder:Launch", { general: "open" });
        forgetShareStates();
        expect(recallShareState("document:5")).toBeUndefined();
        expect(recallShareState("folder:Launch")).toBeUndefined();
    });
});

describe("a share from the row on its way", () => {
    it("is counted until it answers, then forgets every copy and says one landed", () => {
        const heard = jest.fn();
        const stop = subscribeShareChanges(heard);
        const before = shareChangesNow();
        rememberShareState("document:5", { general: "restricted" });

        const finish = startShareChange();
        expect(shareChangesNow()).toEqual({ inFlight: before.inFlight + 1, landed: before.landed });
        expect(recallShareState("document:5")).toBeDefined();

        finish();
        finish(); // a second call changes nothing
        expect(shareChangesNow()).toEqual({ inFlight: before.inFlight, landed: before.landed + 1 });
        expect(recallShareState("document:5")).toBeUndefined();
        expect(heard).toHaveBeenCalledTimes(2);
        stop();
    });
});

describe("names handed from the box to More settings", () => {
    afterEach(() => jest.useRealTimers());

    it("are taken once, by the dialog for the same item", () => {
        const key = shareTargetKey({ kind: "document", id: 5 });
        expect(key).toBe("document:5");
        handOverPicked(key, [ADMIN], "edit");
        expect(takeHandOver("folder:Launch")).toBeUndefined();
        expect(takeHandOver(key)).toEqual(
            expect.objectContaining({ people: [ADMIN], level: "edit" })
        );
        expect(takeHandOver(key)).toBeUndefined();
    });

    it("are dropped if no dialog takes them at once", () => {
        jest.useFakeTimers();
        const key = shareTargetKey({ kind: "folder", path: "Launch" });
        handOverPicked(key, [ADMIN], "view");
        jest.advanceTimersByTime(6000);
        expect(takeHandOver(key)).toBeUndefined();
    });
});
