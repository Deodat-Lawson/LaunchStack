/** @jest-environment jsdom */

/**
 * The people field in the Share box and dialog, driven from the keyboard
 * only: type, Enter, type, Enter, then Enter on the empty field shares.
 */

import React, { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";

import { PeopleInput, type PickedEntry } from "../access/PeopleInput";
import { entryKey, resetPrincipalDirectory } from "../access/principalDirectory";

const PRINCIPALS = {
    users: [
        { id: 2, authUserId: "auth-2", name: "Dev Admin", email: "admin@launchstack.test" },
        { id: 3, authUserId: "auth-3", name: "Dev Member", email: "member@launchstack.test" },
        { id: 4, authUserId: "auth-4", name: "Dev Viewer", email: "viewer@launchstack.test" },
    ],
    groups: [{ id: 7, name: "Design" }],
    roles: [] as { slug: string; name: string }[],
};

const fetchMock = jest.fn(async (url: string) => {
    const body = url.startsWith("/api/workspace/principals") ? PRINCIPALS : {};
    return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(body),
        json: async () => body,
    } as Response;
});

// jsdom has no PointerEvent: a MouseEvent carries the pointer's position.
if (typeof window !== "undefined" && !window.PointerEvent) {
    window.PointerEvent = class extends MouseEvent {} as unknown as typeof PointerEvent;
}

beforeEach(() => {
    fetchMock.mockClear();
    global.fetch = fetchMock as unknown as typeof fetch;
    act(() => resetPrincipalDirectory());
});

function Field({
    browse = false,
    onSubmit = jest.fn(),
    onEscape = jest.fn(),
    present,
}: {
    browse?: boolean;
    onSubmit?: () => void;
    onEscape?: () => void;
    present?: ReadonlySet<string>;
}) {
    const [value, setValue] = useState<PickedEntry[]>([]);
    return (
        <>
            <PeopleInput
                value={value}
                onChange={setValue}
                exclude={new Set()}
                present={present}
                onSubmit={onSubmit}
                onEscape={onEscape}
                browse={browse}
                autoFocus
            />
            <output data-testid="picked">{value.map(v => v.principalName).join(",")}</output>
        </>
    );
}

const picked = () => screen.getByTestId("picked").textContent;

describe("PeopleInput from the keyboard", () => {
    it("picks with Enter, keeps typing for the next, and shares on an empty Enter", async () => {
        const user = userEvent.setup();
        const onSubmit = jest.fn();
        render(<Field onSubmit={onSubmit} />);

        await user.keyboard("Dev Ad");
        expect(await screen.findByRole("option", { name: /Dev Admin/ })).toBeInTheDocument();
        await user.keyboard("{Enter}");
        await user.keyboard("mem");
        await screen.findByRole("option", { name: /Dev Member/ });
        await user.keyboard("{Enter}");
        expect(picked()).toBe("Dev Admin,Dev Member");
        expect(screen.getByRole("combobox")).toHaveValue("");

        await user.keyboard("{Enter}");
        expect(onSubmit).toHaveBeenCalledTimes(1);
        // One load of the directory, however many names were typed.
        expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("principals"))).toHaveLength(
            1
        );
    });

    it("moves through the matches with the arrows", async () => {
        const user = userEvent.setup();
        render(<Field />);
        await user.keyboard("dev");
        await screen.findByRole("option", { name: /Dev Viewer/ });
        await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
        expect(picked()).toBe("Dev Viewer");
    });

    it("takes the last chip back with Backspace on an empty field", async () => {
        const user = userEvent.setup();
        render(<Field />);
        await user.keyboard("design");
        await screen.findByRole("option", { name: /Design/ });
        await user.keyboard("{Enter}");
        expect(picked()).toBe("Design");
        await user.keyboard("{Backspace}");
        expect(picked()).toBe("");
    });

    it("clears a half-typed name with Escape before closing anything", async () => {
        const user = userEvent.setup();
        const onEscape = jest.fn();
        render(<Field onEscape={onEscape} />);
        await user.keyboard("dev");
        await screen.findAllByRole("option");
        await user.keyboard("{Escape}");
        expect(screen.getByRole("combobox")).toHaveValue("");
        expect(onEscape).not.toHaveBeenCalled();
        await user.keyboard("{Escape}");
        expect(onEscape).toHaveBeenCalledTimes(1);
    });

    it("opens the whole list on ↓ but not on focus alone", async () => {
        const user = userEvent.setup();
        render(<Field browse />);
        const input = screen.getByRole("combobox");
        expect(input).toHaveFocus();
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        expect(screen.queryByRole("listbox")).toBeNull();
        await user.keyboard("{ArrowDown}");
        expect(await screen.findAllByRole("option")).toHaveLength(4);
        expect(input).toHaveAttribute("aria-expanded", "true");
    });

    it("chooses no one when the list opens with nothing typed: Enter adds nobody, ↓ then Enter does", async () => {
        const user = userEvent.setup();
        render(<Field browse />);
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        await user.keyboard("{ArrowDown}");
        const options = await screen.findAllByRole("option");
        expect(options.filter(o => o.getAttribute("aria-selected") === "true")).toHaveLength(0);
        await user.keyboard("{Enter}");
        expect(picked()).toBe("");
        await user.keyboard("{ArrowDown}{Enter}");
        expect(picked()).toBe("Dev Admin");
    });

    it("doesn't choose a row that slides under a pointer that stays put", async () => {
        const user = userEvent.setup();
        render(<Field />);
        await user.keyboard("Dev");
        const [first, second] = await screen.findAllByRole("option");
        expect(first).toHaveAttribute("aria-selected", "true");
        // The list moved under a still pointer: the browser reports it over the second row.
        fireEvent.pointerMove(second!, { clientX: 40, clientY: 60 });
        fireEvent.pointerMove(second!, { clientX: 40, clientY: 60 });
        expect(second).toHaveAttribute("aria-selected", "false");
        // A real move chooses it.
        fireEvent.pointerMove(second!, { clientX: 44, clientY: 62 });
        expect(second).toHaveAttribute("aria-selected", "true");
    });

    it("lists someone who already has access as such, and Enter then adds no one, not the role below", async () => {
        PRINCIPALS.roles = [{ slug: "viewer", name: "Viewer" }];
        try {
            const user = userEvent.setup();
            render(<Field present={new Set([entryKey("user", "4")])} />);

            await user.keyboard("vi");
            const has = await screen.findByRole("option", { name: /Dev Viewer/ });
            expect(has).toHaveAttribute("aria-disabled", "true");
            expect(has).toHaveTextContent("Has access");
            expect(screen.getByRole("option", { name: /Viewer\s*Role/ })).toBeInTheDocument();

            // Nothing is chosen: Enter adds no one, and a click on them does nothing.
            await user.keyboard("{Enter}");
            await user.click(has);
            expect(picked()).toBe("");

            // The role is still there for whoever means it: ↓, then Enter.
            await user.keyboard("{ArrowDown}{Enter}");
            expect(picked()).toBe("Viewer");
        } finally {
            PRINCIPALS.roles = [];
        }
    });
});
