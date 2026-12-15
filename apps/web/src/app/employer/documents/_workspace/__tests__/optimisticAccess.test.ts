import { optimisticAccess } from "../access/useRowShare";
import type { PickedEntry } from "../access/PeopleInput";
import type { ItemAccessView } from "../types";

/** What the row shows the moment Share is pressed, before the server answers. */

const mine: ItemAccessView = {
    audience: "private",
    ownAudience: true,
    principalCount: 1,
    canEdit: true,
    canManage: true,
    people: [],
    peopleCount: 0,
};

const pick = (id: number, name: string): PickedEntry => ({
    principalType: "user",
    principalId: String(id),
    principalName: name,
    authUserId: `auth-${id}`,
});

describe("optimisticAccess", () => {
    it("turns a private file shared, with the new faces and counts", () => {
        const next = optimisticAccess(mine, [pick(2, "Dev Admin"), pick(3, "Dev Member")], "view");
        expect(next.audience).toBe("shared");
        expect(next.principalCount).toBe(3);
        expect(next.peopleCount).toBe(2);
        expect(next.people?.map(p => [p.name, p.level])).toEqual([
            ["Dev Admin", "view"],
            ["Dev Member", "view"],
        ]);
    });

    it("keeps at most three faces but counts everyone", () => {
        const next = optimisticAccess(
            mine,
            [pick(2, "A"), pick(3, "B"), pick(4, "C"), pick(5, "D")],
            "edit"
        );
        expect(next.people).toHaveLength(3);
        expect(next.peopleCount).toBe(4);
    });

    it("does not add someone already on it", () => {
        const shared = optimisticAccess(mine, [pick(2, "Dev Admin")], "view");
        expect(optimisticAccess(shared, [pick(2, "Dev Admin")], "view")).toBe(shared);
    });

    it("leaves a file everyone can open as everyone's", () => {
        const everyone: ItemAccessView = { ...mine, audience: "workspace", ownAudience: false };
        const next = optimisticAccess(everyone, [pick(2, "Dev Admin")], "view");
        expect(next.audience).toBe("workspace");
        expect(next.people).toEqual([]);
    });
});
