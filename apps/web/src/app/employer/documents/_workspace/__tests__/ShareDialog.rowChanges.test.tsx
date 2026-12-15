/** @jest-environment jsdom */

/**
 * A share from the row (or its Undo) while the Share dialog is open: the
 * dialog holds Save while it is on its way, reads again when it answers, and
 * carries what the person changed onto that — so Save never writes back a
 * list the row has since changed.
 */

import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";

import {
    addHandedOver,
    ShareDialog,
    type ShareAdapter,
    type ShareGrant,
    type ShareState,
    type ShareTarget,
} from "../access/ShareDialog";
import { startShareChange } from "../access/shareStateCache";
import { peopleApi } from "../settings/people/api";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

beforeAll(() => {
    Element.prototype.scrollIntoView = jest.fn();
    Element.prototype.hasPointerCapture = jest.fn(() => false);
    Element.prototype.releasePointerCapture = jest.fn();
});

const FOLDER: ShareTarget = { kind: "folder", path: "Launch", name: "Launch" };

const person = (id: string, name: string, level: ShareGrant["level"] = "view"): ShareGrant => ({
    principalType: "user",
    principalId: id,
    principalName: name,
    authUserId: null,
    level,
});
const OWNER = person("1", "Dev Owner", "manage");
const ADMIN = person("2", "Dev Admin");
const VIEWER = person("4", "Dev Viewer");

/** Who the server says has it; tests change it the way a row share would. */
let server: ShareGrant[] = [];
/** Set to hold the next load until the test lets it go. */
let holdLoad: Promise<void> | null = null;

const adapter: ShareAdapter = {
    load: jest.fn(async (): Promise<ShareState> => {
        if (holdLoad) await holdLoad;
        return {
            general: "restricted",
            grants: server.map(g => ({ ...g })),
            canManage: true,
            open: { kind: "workspace", workspaceName: "Acme", verb: "open" },
            levels: ["view", "edit", "manage"],
            owner: null,
            audienceCount: null,
        };
    }),
    save: jest.fn(async () => undefined),
};

beforeEach(() => {
    jest.clearAllMocks();
    holdLoad = null;
    global.fetch = jest.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ users: [], groups: [], roles: [] }),
        json: async () => ({ users: [], groups: [], roles: [] }),
    })) as unknown as typeof fetch;
});

function renderDialog() {
    render(<ShareDialog target={FOLDER} onClose={jest.fn()} adapter={adapter} />);
}

const saveButton = () => screen.getByRole("button", { name: "Save" });
const savedIds = () =>
    (adapter.save as jest.Mock).mock.calls[0][1].grants.map((g: ShareGrant) => g.principalId);

describe("ShareDialog while the row shares", () => {
    it("reads again after an Undo from the row, so Save doesn't give back what it took off", async () => {
        const user = userEvent.setup();
        server = [OWNER, ADMIN, VIEWER];
        renderDialog();
        expect(await screen.findByText("Dev Admin")).toBeInTheDocument();

        // They take Dev Viewer off in the dialog…
        await user.click(screen.getByRole("button", { name: "Remove Dev Viewer" }));
        await waitFor(() => expect(saveButton()).toBeEnabled());

        // …while the row's Undo takes Dev Admin off: Save waits for it.
        let finish = () => {};
        act(() => {
            finish = startShareChange();
        });
        expect(saveButton()).toBeDisabled();
        server = [OWNER, VIEWER];
        act(() => finish());

        await waitFor(() => expect(screen.queryByText("Dev Admin")).toBeNull());
        expect(screen.queryByText("Dev Viewer")).toBeNull();
        await waitFor(() => expect(saveButton()).toBeEnabled());
        await user.click(saveButton());
        expect(savedIds()).toEqual(["1"]);
    });

    it("waits for a row share that was on its way when it opened, and keeps who it added", async () => {
        const user = userEvent.setup();
        server = [OWNER, VIEWER];
        let finish = () => {};
        act(() => {
            finish = startShareChange();
        });
        renderDialog();
        expect(await screen.findByText("Dev Viewer")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Remove Dev Viewer" }));
        expect(saveButton()).toBeDisabled();

        // The row's share of Dev Admin lands.
        server = [OWNER, VIEWER, ADMIN];
        act(() => finish());

        expect(await screen.findByText("Dev Admin")).toBeInTheDocument();
        expect(screen.queryByText("Dev Viewer")).toBeNull();
        await waitFor(() => expect(saveButton()).toBeEnabled());
        await user.click(saveButton());
        expect(savedIds()).toEqual(["1", "2"]);
    });
});

describe("a group made in the dialog", () => {
    it("is kept when a row's Undo lands while it is open", async () => {
        const user = userEvent.setup();
        jest.spyOn(peopleApi.groups, "create").mockResolvedValue({
            group: { id: 30, name: "Launch crew" },
        } as never);
        jest.spyOn(peopleApi.groups, "addMembers").mockResolvedValue({} as never);
        const self = { ...OWNER, authUserId: "auth-owner" };
        server = [self, ADMIN, VIEWER];
        render(
            <ShareDialog
                target={FOLDER}
                onClose={jest.fn()}
                adapter={adapter}
                selfAuthId="auth-owner"
            />
        );
        expect(await screen.findByText("Dev Admin")).toBeInTheDocument();

        // Dev Admin and Dev Viewer become the group "Launch crew".
        await user.click(screen.getByRole("button", { name: /Make a group of these 2 people/ }));
        await user.type(screen.getByRole("textbox", { name: "New group name" }), "Launch crew");
        await user.click(screen.getByRole("button", { name: "Create" }));
        expect(await screen.findByText("Launch crew")).toBeInTheDocument();
        expect(peopleApi.groups.addMembers).toHaveBeenCalledWith(30, [2, 4]);

        // The row's Undo takes Dev Viewer off: the dialog reads again.
        let finish = () => {};
        act(() => {
            finish = startShareChange();
        });
        server = [self, ADMIN];
        act(() => finish());
        await waitFor(() => expect(adapter.load).toHaveBeenCalledTimes(2));

        await waitFor(() => expect(saveButton()).toBeEnabled());
        expect(screen.getByText("Launch crew")).toBeInTheDocument();
        expect(screen.queryByText("Dev Admin")).toBeNull();
        expect(screen.queryByText("Dev Viewer")).toBeNull();
        await user.click(saveButton());
        const saved = (adapter.save as jest.Mock).mock.calls[0][1].grants as ShareGrant[];
        expect(saved.map(g => `${g.principalType}:${g.principalId}`)).toEqual([
            "user:1",
            "group:30",
        ]);
    });
});

describe("ShareDialog's Save when a row change lands", () => {
    it("is never on, not even for one render, between the answer and the dialog's re-read", async () => {
        const user = userEvent.setup();
        server = [OWNER, ADMIN, VIEWER];
        renderDialog();
        expect(await screen.findByText("Dev Admin")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Remove Dev Viewer" }));
        await waitFor(() => expect(saveButton()).toBeEnabled());

        let finish = () => {};
        act(() => {
            finish = startShareChange();
        });
        expect(saveButton()).toBeDisabled();

        // Every change to Save's `disabled` from here on, including ones undone in the same act.
        const flips = new MutationObserver(() => {});
        flips.observe(saveButton(), { attributes: true, attributeFilter: ["disabled"] });
        let release = () => {};
        holdLoad = new Promise<void>(resolve => {
            release = resolve;
        });
        server = [OWNER, VIEWER];
        act(() => finish());
        expect(flips.takeRecords()).toHaveLength(0);
        expect(saveButton()).toBeDisabled();
        await user.click(saveButton());
        expect(adapter.save).not.toHaveBeenCalled();

        await act(async () => release());
        await waitFor(() => expect(saveButton()).toBeEnabled());
        flips.disconnect();
        await user.click(saveButton());
        expect(savedIds()).toEqual(["1"]);
    });
});

describe("names handed over from the box", () => {
    const picked = (id: string, name: string) => ({
        principalType: "user" as const,
        principalId: id,
        principalName: name,
        authUserId: null,
    });

    it("adds new people at the box's level", () => {
        const result = addHandedOver([OWNER], [picked("2", "Dev Admin")], "edit");
        expect(result.map(g => `${g.principalId}:${g.level}`)).toEqual(["1:manage", "2:edit"]);
    });

    it("raises someone listed already, and never lowers them", () => {
        const listed = [OWNER, { ...ADMIN, level: "edit" as const }, VIEWER];
        const lowered = addHandedOver(listed, [picked("2", "Dev Admin")], "view");
        expect(lowered.map(g => `${g.principalId}:${g.level}`)).toEqual([
            "1:manage",
            "2:edit",
            "4:view",
        ]);
        const raised = addHandedOver(listed, [picked("4", "Dev Viewer")], "edit");
        expect(raised.map(g => `${g.principalId}:${g.level}`)).toEqual([
            "1:manage",
            "2:edit",
            "4:edit",
        ]);
    });
});
