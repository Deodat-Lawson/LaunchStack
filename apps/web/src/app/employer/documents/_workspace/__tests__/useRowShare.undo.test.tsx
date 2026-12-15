/** @jest-environment jsdom */

/**
 * Undo on a share from the row runs once, and pressing it while the share is
 * still on its way doesn't bring the confirmation (and another Undo) back
 * when the server answers that some of them had access already.
 */

import { act, renderHook } from "@testing-library/react";
import { toast } from "sonner";

import { useRowShare } from "../access/useRowShare";
import { peopleApi } from "../settings/people/api";
import type { ItemAccessView, ShareChange } from "../types";

jest.mock("sonner", () => ({
    toast: Object.assign(jest.fn(), {
        success: jest.fn(() => "share-toast"),
        info: jest.fn(),
        error: jest.fn(),
    }),
}));

const FOLDER = { kind: "folder" as const, path: "Launch", name: "Launch" };
const ACCESS: ItemAccessView = {
    audience: "private",
    ownAudience: true,
    principalCount: 1,
    canEdit: true,
    canManage: true,
    canDelete: true,
    people: [],
    peopleCount: 0,
};
const pick = (id: string, name: string) => ({
    principalType: "user" as const,
    principalId: id,
    principalName: name,
    authUserId: null,
});
const view = (id: string, name: string) => ({
    principalType: "user" as const,
    principalId: id,
    name,
    authUserId: null,
    level: "view" as const,
});
const change = (over: Partial<ShareChange> = {}): ShareChange => ({
    folders: [{ path: "Launch", access: ACCESS }],
    documents: [],
    added: [],
    raised: [],
    removed: [],
    ...over,
});

it("runs Undo once, and doesn't offer it again when the share answers after it was pressed", async () => {
    let answer: (value: ShareChange) => void = () => {};
    const changeFolderPeople = jest
        .spyOn(peopleApi.access, "changeFolderPeople")
        .mockImplementationOnce(
            () =>
                new Promise<ShareChange>(resolve => {
                    answer = resolve;
                })
        )
        .mockResolvedValue(change({ removed: [view("2", "Dev Admin")] }));
    const patchAccess = jest.fn(() => () => undefined);
    const { result } = renderHook(() => useRowShare({ patchAccess }));

    act(() => {
        result.current(FOLDER, [pick("2", "Dev Admin"), pick("4", "Dev Viewer")], "view", ACCESS);
    });
    const offered = (toast.success as jest.Mock).mock.calls;
    expect(offered).toHaveLength(1);
    const undo = offered[0][1].action.onClick as () => void;

    // Pressed while the share is on its way, and pressed again.
    act(() => {
        undo();
        undo();
    });

    // Dev Viewer had access already: only Dev Admin was added.
    await act(async () => {
        answer(change({ added: [view("2", "Dev Admin")] }));
        await Promise.resolve();
    });
    await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
    });

    // No confirmation came back with another Undo…
    expect((toast.success as jest.Mock).mock.calls.filter(([, opts]) => opts?.action)).toHaveLength(
        1
    );
    // …and the share was taken back exactly once.
    expect(changeFolderPeople).toHaveBeenCalledTimes(2);
    expect(changeFolderPeople.mock.calls[1]?.[1]).toEqual({
        remove: [{ principalType: "user", principalId: "2" }],
        set: [],
    });
    expect(toast).toHaveBeenCalledWith("Sharing undone", { description: "Launch" });
});
