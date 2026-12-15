/** @jest-environment jsdom */
import React from "react";
import type * as ReactModule from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { AskPanel, type AskPanelProps } from "../AskPanel";
import type { ThreadMessage } from "../types";

/**
 * "Make segments" on a Chat answer (growth segment from Ask, B1): a labelled
 * action after the icon verbs on every finished answer, never on a question
 * or an answer still arriving, failed or stopped; shared chats too.
 */

jest.mock("../../../_chrome/EmployerWorkspaceSwitcherContext", () => ({
    useEmployerWorkspaceSwitcher: () => ({ name: "Workspace" }),
}));
jest.mock("../ChatComposer", () => ({
    Composer: () => {
        const React = jest.requireActual<typeof ReactModule>("react");
        return React.createElement("div", { "data-testid": "composer" });
    },
}));
jest.mock("../AskStarters", () => ({ AskStarters: () => null }));
jest.mock("~/lib/profile/use-people", () => ({
    usePeople: () => ({}),
}));

const QUESTION: ThreadMessage = {
    id: "q1",
    role: "user",
    text: "Who do I sell to?",
    createdAt: "2026-11-27T01:00:00Z",
};
const ANSWER: ThreadMessage = {
    id: "a1",
    role: "assistant",
    text: "Mid-sized 3PL providers and returns processors.",
    createdAt: "2026-11-27T01:00:07Z",
    status: "complete",
};

function mount(overrides: Partial<AskPanelProps> = {}) {
    const props: AskPanelProps = {
        sources: [],
        selected: [],
        setSelected: jest.fn(),
        thread: [QUESTION, ANSWER],
        sendMessage: jest.fn(),
        isSending: false,
        onOpenAdd: jest.fn(),
        onNewChat: jest.fn(),
        openPalette: jest.fn(),
        onStudioNavigate: jest.fn(),
        onMakeSegments: jest.fn(),
        ...overrides,
    };
    return { ...render(<AskPanel {...props} />), props };
}

function answerToolbar(index: number): HTMLElement {
    const message = document.querySelector<HTMLElement>(`[data-chat-message="${index}"]`);
    if (!message) throw new Error(`no message ${index}`);
    return within(message).getByRole("toolbar");
}

describe("Make segments on a Chat answer", () => {
    it("is a labelled button after the answer's icon verbs and hands over its index", () => {
        const { props } = mount({ onSaveMessage: jest.fn() });
        const toolbar = answerToolbar(1);
        const button = within(toolbar).getByRole("button", { name: "Make segments" });
        // After the icon verbs, the last thing in the row.
        const buttons = within(toolbar).getAllByRole("button");
        expect(buttons[buttons.length - 1]).toBe(button);
        expect(buttons[buttons.length - 2]).toHaveAccessibleName("Save answer as a note");

        fireEvent.click(button);
        expect(props.onMakeSegments).toHaveBeenCalledWith(1);
    });

    it("is not offered on a question", () => {
        mount();
        expect(
            within(answerToolbar(0)).queryByRole("button", { name: "Make segments" })
        ).not.toBeInTheDocument();
        expect(screen.getAllByRole("button", { name: "Make segments" })).toHaveLength(1);
    });

    it("is not offered while the answer is still arriving", () => {
        mount({
            thread: [QUESTION, { ...ANSWER, text: "Mid-sized ship", status: "streaming" }],
            isSending: true,
        });
        expect(screen.queryByRole("button", { name: "Make segments" })).not.toBeInTheDocument();
    });

    it.each([
        ["failed", { status: "error" as const }],
        ["was stopped part-way", { status: "stopped" as const }],
        ["is empty", { text: "   " }],
    ])("is not offered on an answer that %s", (_label, change) => {
        mount({ thread: [QUESTION, { ...ANSWER, ...change }] });
        expect(screen.queryByRole("button", { name: "Make segments" })).not.toBeInTheDocument();
    });

    it("is offered on a stored answer, which carries no status", () => {
        mount({ thread: [QUESTION, { ...ANSWER, status: undefined }] });
        expect(screen.getByRole("button", { name: "Make segments" })).toBeInTheDocument();
    });

    it("is not offered when Growth can't be opened (no handler)", () => {
        mount({ onMakeSegments: undefined });
        expect(screen.queryByRole("button", { name: "Make segments" })).not.toBeInTheDocument();
    });

    it("is offered in a chat shared with you", () => {
        const { props } = mount({
            readOnly: { ownerAuthUserId: "user-a", onContinue: jest.fn() },
        });
        fireEvent.click(screen.getByRole("button", { name: "Make segments" }));
        expect(props.onMakeSegments).toHaveBeenCalledWith(1);
    });

    it("stays in view on the last answer and shows on hover or focus on older ones", () => {
        const { props } = mount({
            thread: [
                QUESTION,
                ANSWER,
                { ...QUESTION, id: "q2", text: "And in Europe?" },
                { ...ANSWER, id: "a2", text: "Warehouses in Rotterdam and Hamburg." },
            ],
        });
        const older = within(answerToolbar(1)).getByRole("button", { name: "Make segments" });
        const latest = within(answerToolbar(3)).getByRole("button", { name: "Make segments" });
        expect(latest).not.toHaveClass("opacity-0");
        expect(older).toHaveClass(
            "opacity-0",
            "group-hover/answer:opacity-100",
            "group-focus-within/answer:opacity-100",
            "focus-visible:opacity-100"
        );
        // Hidden is only visual: it stays in the tab order and in the toolbar.
        expect(older).not.toHaveAttribute("tabindex", "-1");
        expect(older.closest("[data-chat-message]")).toHaveClass("group/answer");
        fireEvent.click(older);
        expect(props.onMakeSegments).toHaveBeenCalledWith(1);
    });
});
