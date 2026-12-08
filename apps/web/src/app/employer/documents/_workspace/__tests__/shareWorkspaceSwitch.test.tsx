/** @jest-environment jsdom */

/**
 * Switching workspace keeps the page's modules alive (client-side
 * navigation). What the share surfaces hold for one workspace must not show
 * in the next, and a share box open across the switch must load the new
 * workspace's people rather than wait forever.
 */

import { act, renderHook, waitFor } from "@testing-library/react";

import {
    resetPrincipalDirectory,
    usePrincipalDirectory,
    useDirectoryWorkspace,
} from "../access/principalDirectory";
import {
    handOverPicked,
    recallShareState,
    rememberShareState,
    takeHandOver,
    useShareStateWorkspace,
} from "../access/shareStateCache";
import { peopleApi } from "../settings/people/api";

describe("the Share dialog's copies across a workspace switch", () => {
    it("keeps them within a workspace and drops them, hand-overs too, when it changes", () => {
        const { rerender } = renderHook(({ id }) => useShareStateWorkspace(id), {
            initialProps: { id: 1 as number | null },
        });
        rememberShareState("folder:Launch", { grants: ["Acme's people"] });

        rerender({ id: null }); // the profile reloading says nothing
        rerender({ id: 1 });
        expect(recallShareState("folder:Launch")).toEqual({ grants: ["Acme's people"] });

        handOverPicked("folder:Launch", ["Dev Viewer"], "view");
        rerender({ id: 2 });
        expect(recallShareState("folder:Launch")).toBeUndefined();
        expect(takeHandOver("folder:Launch")).toBeUndefined();
    });
});

describe("the people directory across a workspace switch", () => {
    const principals = jest.spyOn(peopleApi.access, "principals");

    beforeEach(() => {
        principals.mockReset();
        act(() => resetPrincipalDirectory());
    });

    it("loads the next workspace's people for a box that stays open", async () => {
        principals
            .mockResolvedValueOnce({
                users: [{ id: 1, name: "Acme Person", email: "acme@example.test" }],
                groups: [],
                roles: [],
            } as never)
            .mockResolvedValueOnce({
                users: [{ id: 9, name: "Globex Person", email: "globex@example.test" }],
                groups: [],
                roles: [],
            } as never);

        const workspace = renderHook(({ id }) => useDirectoryWorkspace(id), {
            initialProps: { id: 1 },
        });
        const box = renderHook(() => usePrincipalDirectory(true));
        await waitFor(() =>
            expect(box.result.current.directory?.entries.map(e => e.principalName)).toEqual([
                "Acme Person",
            ])
        );

        workspace.rerender({ id: 2 });
        await waitFor(() =>
            expect(box.result.current.directory?.entries.map(e => e.principalName)).toEqual([
                "Globex Person",
            ])
        );
        expect(box.result.current.loading).toBe(false);
        expect(principals).toHaveBeenCalledTimes(2);
    });
});
