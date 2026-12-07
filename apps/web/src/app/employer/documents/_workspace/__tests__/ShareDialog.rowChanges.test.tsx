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
    ShareDialog,
    type ShareAdapter,
    type ShareGrant,
    type ShareState,
    type ShareTarget,
} from "../access/ShareDialog";
import { startShareChange } from "../access/shareStateCache";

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

const adapter: ShareAdapter = {
    load: jest.fn(
        async (): Promise<ShareState> => ({
            general: "restricted",
            grants: server.map(g => ({ ...g })),
            canManage: true,
            open: { kind: "workspace", workspaceName: "Acme", verb: "open" },
            levels: ["view", "edit", "manage"],
            owner: null,
            audienceCount: null,
        })
    ),
    save: jest.fn(async () => undefined),
};

beforeEach(() => {
    jest.clearAllMocks();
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
