/** @jest-environment jsdom */

/**
 * Commitments as a timeline: open and settled rows with the weekly briefs
 * drawn as dashed lines, a check-in in place under any open row, Change with
 * Reopen inside it for a settled one, the "did it happen?" card for a promise
 * that is late or nearly due, and adding a commitment by hand, offered from
 * the first render. A row names the topic it was promised on, and a settled
 * one when it was due. Every write carries the version the row was read at;
 * a member without edit rights reads the same timeline with no way to write.
 */
import "@testing-library/jest-dom";
import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";

import type * as VantageApi from "~/app/employer/tools/vantage/api";
import type { CommitmentDto } from "~/app/employer/tools/vantage/api";

jest.mock("sonner", () => ({ toast: Object.assign(jest.fn(), { error: jest.fn() }) }));

const mockApi = {
    commitments: jest.fn(),
    overview: jest.fn(),
    patchCommitment: jest.fn(),
    addCommitment: jest.fn(),
};
const mockList = jest.fn();
jest.mock("~/app/employer/tools/vantage/api", () => ({
    ...jest.requireActual<typeof VantageApi>("~/app/employer/tools/vantage/api"),
    vantageApi: new Proxy(
        {},
        { get: (_target, name: string) => mockApi[name as keyof typeof mockApi] }
    ),
    weeklyReviewApi: new Proxy({}, { get: () => mockList }),
}));
let mockCanEdit = true;
jest.mock("~/lib/use-permissions", () => ({
    usePermissions: () => ({
        can: (permission: string) => mockCanEdit && permission === "documents.edit",
    }),
}));

import { CommitmentsScreen } from "~/app/employer/tools/vantage/_screens/CommitmentsScreen";
import { fmtDate } from "~/app/employer/tools/vantage/_lib/format";

import { briefList, daysFromToday, mondaysAgo, noonOn, TODAY } from "../vantage/capture-factories";
import { commitment, overview } from "../vantage/factories";

const mockToast = jest.mocked(toast);

const late = commitment({
    id: "c-update",
    title: "Send the investor update",
    owner: "Dana",
    dueOn: daysFromToday(-2),
    test: "Three investors reply",
    createdAt: noonOn(daysFromToday(-6)),
    canEdit: true,
});
const ahead = commitment({
    id: "c-soc2",
    title: "Draft the SOC 2 checklist",
    owner: "Ravi",
    dueOn: daysFromToday(6),
    shared: true,
    createdAt: noonOn(daysFromToday(-1)),
    canEdit: true,
});
const done = commitment({
    id: "c-beta",
    title: "Ship the approvals beta",
    owner: "Ravi",
    dueOn: daysFromToday(-1),
    status: "done",
    outcome: "Live for three pilot teams",
    resolvedAt: noonOn(daysFromToday(-1)),
    createdAt: noonOn(daysFromToday(-8)),
    canEdit: true,
});
const theirs = commitment({
    id: "c-theirs",
    title: "Shared action",
    owner: "Maya",
    dueOn: daysFromToday(4),
    shared: true,
    canEdit: false,
});

let ledger: CommitmentDto[];

beforeEach(() => {
    jest.clearAllMocks();
    mockCanEdit = true;
    ledger = [late, ahead, done, theirs];
    mockApi.commitments.mockImplementation(() => Promise.resolve({ commitments: ledger }));
    mockApi.overview.mockImplementation(() =>
        Promise.resolve(
            overview({ today: TODAY, checkIns: ledger.filter(c => c.status === "open") })
        )
    );
    mockApi.patchCommitment.mockImplementation((id: string, patch: Partial<CommitmentDto>) => {
        ledger = ledger.map(c =>
            c.id === id ? { ...c, ...patch, contentVersion: c.contentVersion + 1 } : c
        );
        return Promise.resolve({ commitment: ledger.find(c => c.id === id) });
    });
    mockApi.addCommitment.mockImplementation((input: Partial<CommitmentDto>) => {
        const added = commitment({ ...input, id: "c-new", canEdit: true });
        ledger = [...ledger, added];
        return Promise.resolve({ commitment: added });
    });
    mockList.mockResolvedValue(briefList([mondaysAgo(2), mondaysAgo(1)]));
});

beforeAll(() => {
    Element.prototype.scrollIntoView ??= () => undefined;
});

async function renderScreen() {
    render(<CommitmentsScreen />);
    await screen.findByText(ahead.title);
}

const checkInFor = (title: string) =>
    screen.getByRole("button", { name: "Check in", description: title });

describe("the timeline", () => {
    it("counts what is open and late, and lists open and settled promises in their groups", async () => {
        await renderScreen();

        expect(screen.getByRole("heading", { level: 1, name: "Commitments" })).toBeInTheDocument();
        expect(screen.getByText(/3 open, 1 late\./)).toBeInTheDocument();
        expect(
            screen.getByRole("region", { name: /^Commitments on a timeline from / })
        ).toBeInTheDocument();
        const open = screen.getByRole("region", { name: "Open" });
        const settled = screen.getByRole("region", { name: "Settled" });
        expect(within(open).getByText(late.title)).toBeInTheDocument();
        expect(within(open).getByText(ahead.title)).toBeInTheDocument();
        expect(within(open).getByText(theirs.title)).toBeInTheDocument();
        expect(within(settled).getByText(done.title)).toBeInTheDocument();
        expect(
            within(settled).getByText(/Learned: Live for three pilot teams/)
        ).toBeInTheDocument();
    });

    it("draws each weekly brief in the window as a labelled line, and reads them only", async () => {
        await renderScreen();

        await waitFor(() => expect(screen.getAllByText(/^\w{3} \d{1,2} brief$/)).toHaveLength(2));
        expect(mockList).toHaveBeenCalledWith();
        expect(screen.getByText("Weekly brief")).toBeInTheDocument();
    });

    it("offers Check in and Change only on the rows this viewer may answer", async () => {
        await renderScreen();

        expect(screen.getAllByRole("button", { name: "Check in" })).toHaveLength(2);
        expect(screen.getAllByRole("button", { name: "Change" })).toHaveLength(1);
        expect(
            screen.queryByRole("button", { name: "Check in", description: theirs.title })
        ).toBeNull();
    });
});

describe("checking in from a row", () => {
    it("opens under the row, asks for an outcome, and saves with the version it read", async () => {
        await renderScreen();
        const reads = mockApi.commitments.mock.calls.length;

        fireEvent.click(checkInFor(ahead.title));
        expect(checkInFor(ahead.title)).toHaveAttribute("aria-expanded", "true");
        const panel = screen.getByRole("group", { name: `Check in: ${ahead.title}` });
        const choice = within(panel).getByRole("radiogroup", { name: "Did it happen?" });
        expect(within(choice).getByRole("radio", { name: "Done" })).toHaveFocus();
        expect(within(panel).getByRole("button", { name: "Save check-in" })).toBeDisabled();

        fireEvent.click(within(choice).getByRole("radio", { name: "Done" }));
        fireEvent.change(within(panel).getByLabelText("What was learned"), {
            target: { value: "Checklist shared with two customers" },
        });
        await act(async () =>
            fireEvent.click(within(panel).getByRole("button", { name: "Save check-in" }))
        );

        expect(mockApi.patchCommitment).toHaveBeenCalledWith(ahead.id, {
            expectedContentVersion: ahead.contentVersion,
            status: "done",
            outcome: "Checklist shared with two customers",
        });
        expect(mockToast).toHaveBeenCalledWith("Marked done");
        // A plain notice: no Undo on a check-in.
        expect(mockToast.mock.calls.at(-1)).toHaveLength(1);
        await waitFor(() => expect(mockApi.commitments.mock.calls.length).toBeGreaterThan(reads));
        await waitFor(() =>
            expect(
                within(screen.getByRole("region", { name: "Settled" })).getByText(ahead.title)
            ).toBeInTheDocument()
        );
    });

    it("asks the commitment's own test when it has one, and Escape closes without writing", async () => {
        await renderScreen();

        fireEvent.click(checkInFor(late.title));
        const panel = screen.getByRole("group", { name: `Check in: ${late.title}` });
        expect(
            within(panel).getByRole("radiogroup", {
                name: "Was it resolved? Three investors reply",
            })
        ).toBeInTheDocument();
        fireEvent.keyDown(panel, { key: "Escape" });

        expect(screen.queryByRole("group", { name: `Check in: ${late.title}` })).toBeNull();
        expect(checkInFor(late.title)).toHaveFocus();
        expect(mockApi.patchCommitment).not.toHaveBeenCalled();
    });

    it("keeps one panel open at a time", async () => {
        await renderScreen();

        fireEvent.click(checkInFor(late.title));
        fireEvent.click(checkInFor(ahead.title));

        expect(screen.queryByRole("group", { name: `Check in: ${late.title}` })).toBeNull();
        expect(screen.getByRole("group", { name: `Check in: ${ahead.title}` })).toBeInTheDocument();
    });
});

describe("changing a settled answer", () => {
    it("shows the answer chosen, saves only a change, and Reopen sits inside it", async () => {
        await renderScreen();

        fireEvent.click(screen.getByRole("button", { name: "Change", description: done.title }));
        const panel = screen.getByRole("group", { name: `Check in: ${done.title}` });
        expect(within(panel).getByRole("radio", { name: "Done" })).toBeChecked();
        expect(within(panel).getByLabelText("What was learned")).toHaveValue(done.outcome);
        expect(within(panel).getByRole("button", { name: "Save" })).toBeDisabled();

        fireEvent.click(within(panel).getByRole("radio", { name: "Missed" }));
        expect(within(panel).getByRole("button", { name: "Save" })).toBeEnabled();

        await act(async () =>
            fireEvent.click(within(panel).getByRole("button", { name: "Reopen" }))
        );
        expect(mockApi.patchCommitment).toHaveBeenCalledTimes(1);
        expect(mockApi.patchCommitment).toHaveBeenCalledWith(done.id, {
            expectedContentVersion: done.contentVersion,
            status: "open",
            outcome: done.outcome,
        });
        expect(mockToast).toHaveBeenCalledWith("Reopened");
        await waitFor(() =>
            expect(
                within(screen.getByRole("region", { name: "Open" })).getByText(done.title)
            ).toBeInTheDocument()
        );
    });
});

describe("the due card", () => {
    it("asks about a late promise above the timeline, with its answers on the card", async () => {
        await renderScreen();

        const card = await screen.findByRole("article", { name: `Check in: ${late.title}` });
        expect(within(card).getByText(`Did “${late.title}” happen?`)).toBeInTheDocument();
        expect(within(card).getByText(/2 days late/)).toBeInTheDocument();
        expect(within(card).getByText(/Settled by: Three investors reply/)).toBeInTheDocument();
        // Due in six days: not asked yet.
        expect(screen.queryByRole("article", { name: `Check in: ${ahead.title}` })).toBeNull();

        fireEvent.click(within(card).getByRole("radio", { name: "Missed" }));
        fireEvent.change(within(card).getByLabelText("What was learned"), {
            target: { value: "Waiting on the approved figures" },
        });
        await act(async () =>
            fireEvent.click(within(card).getByRole("button", { name: "Save check-in" }))
        );

        expect(mockApi.patchCommitment).toHaveBeenCalledWith(late.id, {
            expectedContentVersion: late.contentVersion,
            status: "missed",
            outcome: "Waiting on the approved figures",
        });
        await waitFor(() =>
            expect(screen.queryByRole("article", { name: `Check in: ${late.title}` })).toBeNull()
        );
    });

    it("is not offered for a promise this viewer cannot answer", async () => {
        const mine = { ...late, id: "c-auditor", title: "Book the auditor" };
        ledger = [{ ...late, canEdit: false }, mine, ahead];
        await renderScreen();

        // The cards are there once the overview is read: one for the promise this viewer owns.
        expect(
            await screen.findByRole("article", { name: `Check in: ${mine.title}` })
        ).toBeInTheDocument();
        expect(screen.queryByRole("article", { name: `Check in: ${late.title}` })).toBeNull();
    });
});

describe("adding a commitment", () => {
    it("adds one by hand, private unless shared, with its test", async () => {
        await renderScreen();

        fireEvent.click(screen.getByRole("button", { name: "Add a commitment" }));
        const dialog = screen.getByRole("dialog", { name: "Add a commitment" });
        const add = within(dialog).getByRole("button", { name: "Add" });
        fireEvent.change(within(dialog).getByLabelText("Action"), {
            target: { value: "Call the bank about the API" },
        });
        fireEvent.change(within(dialog).getByLabelText("Owner"), { target: { value: "Maya" } });
        fireEvent.change(within(dialog).getByLabelText("Due"), {
            target: { value: daysFromToday(3) },
        });
        expect(add).toBeDisabled();
        fireEvent.change(within(dialog).getByLabelText(/^The test/), {
            target: { value: "A call is booked" },
        });
        await act(async () => fireEvent.click(add));

        expect(mockApi.addCommitment).toHaveBeenCalledWith({
            title: "Call the bank about the API",
            owner: "Maya",
            dueOn: daysFromToday(3),
            test: "A call is booked",
            shared: false,
        });
        expect(mockToast).toHaveBeenCalledWith("Commitment added");
        expect(await screen.findByText("Call the bank about the API")).toBeInTheDocument();
    });

    it("says who can see it in words, and shares it when Shared is chosen", async () => {
        await renderScreen();

        fireEvent.click(screen.getByRole("button", { name: "Add a commitment" }));
        const dialog = screen.getByRole("dialog", { name: "Add a commitment" });
        const who = within(dialog).getByRole("radiogroup", { name: "Visible to the program" });
        expect(within(who).getByRole("radio", { name: "Private" })).toBeChecked();
        fireEvent.click(within(who).getByRole("radio", { name: "Shared" }));
        // Clicking the chosen one again keeps it.
        fireEvent.click(within(who).getByRole("radio", { name: "Shared" }));
        expect(within(who).getByRole("radio", { name: "Shared" })).toBeChecked();

        fireEvent.change(within(dialog).getByLabelText("Action"), {
            target: { value: "Share the pilot results" },
        });
        fireEvent.change(within(dialog).getByLabelText("Owner"), { target: { value: "Ravi" } });
        fireEvent.change(within(dialog).getByLabelText("Due"), {
            target: { value: daysFromToday(5) },
        });
        fireEvent.change(within(dialog).getByLabelText(/^The test/), {
            target: { value: "Posted to the program" },
        });
        await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Add" })));

        expect(mockApi.addCommitment).toHaveBeenCalledWith(
            expect.objectContaining({ title: "Share the pilot results", shared: true })
        );
    });

    it("says so when nothing is promised yet, with the way to add one", async () => {
        ledger = [];
        render(<CommitmentsScreen />);

        expect(await screen.findByText("No commitments yet")).toBeInTheDocument();
        // What V2 does: it asks here when one comes due (no agenda, no topic).
        expect(
            screen.getByText(
                "A commitment is a promise with an owner, a due date and the test that would settle it. When one comes due, Vantage asks here whether it happened."
            )
        ).toBeInTheDocument();
        // One way to add: the empty block's, not the header's as well.
        expect(screen.getAllByRole("button", { name: "Add a commitment" })).toHaveLength(1);
    });
});

describe("adding before the ledger is read", () => {
    it("offers Add a commitment while the ledger is still being read", async () => {
        mockApi.commitments.mockReturnValue(new Promise(() => undefined));
        render(<CommitmentsScreen />);

        fireEvent.click(screen.getByRole("button", { name: "Add a commitment" }));
        expect(await screen.findByRole("dialog", { name: "Add a commitment" })).toBeInTheDocument();
    });

    it("still offers it when the ledger cannot be read", async () => {
        mockApi.commitments.mockRejectedValue(new Error("Network down"));
        render(<CommitmentsScreen />);

        expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Add a commitment" })).toBeInTheDocument();
    });

    it("never offers it to a member without edit rights", async () => {
        mockCanEdit = false;
        mockApi.commitments.mockRejectedValue(new Error("Network down"));
        render(<CommitmentsScreen />);

        expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Add a commitment" })).toBeNull();
    });
});

describe("where a promise came from", () => {
    const rowOf = (title: string) => screen.getByText(title).closest("li")!;

    it("names the topic it was promised on, on the row and on the due card", async () => {
        ledger = [
            { ...late, topicTitle: "Investor relations" },
            { ...ahead, topicTitle: "SOC 2 for the bank pilot" },
            done,
        ];
        await renderScreen();

        // The desktop line and the phone line both say it.
        expect(
            within(rowOf(ahead.title)).getAllByText(/from “SOC 2 for the bank pilot”/)
        ).toHaveLength(2);
        // A commitment added by hand has no topic, and says nothing about one.
        expect(within(rowOf(done.title)).queryByText(/from “/)).toBeNull();
        const card = await screen.findByRole("article", { name: `Check in: ${late.title}` });
        expect(within(card).getByText(/from “Investor relations”/)).toBeInTheDocument();
    });

    it("says when a settled one was due, beside when it was settled", async () => {
        const dueEarlier = { ...done, dueOn: daysFromToday(-5) };
        ledger = [dueEarlier, ahead];
        await renderScreen();

        const row = rowOf(done.title);
        const wasDue = `was due ${fmtDate(dueEarlier.dueOn, "en")}`;
        expect(within(row).getAllByText(new RegExp(wasDue))).toHaveLength(2);
        expect(within(row).getByText(/Learned: Live for three pilot teams/)).toBeInTheDocument();
        // An open row says its due date its own way.
        expect(within(rowOf(ahead.title)).queryByText(/was due/)).toBeNull();
    });
});

describe("without edit rights", () => {
    it("reads the same timeline with nothing to write", async () => {
        mockCanEdit = false;
        await renderScreen();

        expect(screen.getByText(done.title)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Add a commitment" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Check in" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
        expect(screen.queryByRole("article", { name: `Check in: ${late.title}` })).toBeNull();
    });
});

describe("when the ledger cannot be read", () => {
    it("says so with Try again, which reads it again", async () => {
        mockApi.commitments.mockRejectedValueOnce(new Error("Network down"));
        render(<CommitmentsScreen />);

        fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
        expect(await screen.findByText(ahead.title)).toBeInTheDocument();
    });
});
