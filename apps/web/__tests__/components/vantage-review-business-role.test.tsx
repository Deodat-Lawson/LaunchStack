/** @jest-environment jsdom */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { renderWithLocale } from "~/i18n/testing/render";
import { ReviewBusinessRoleForm } from "~/app/employer/tools/vantage/_components/ReviewBusinessRoleForm";
import type { WeeklyReviewRoleDto } from "~/server/vantage/weekly-review-client-types";

const role: NonNullable<WeeklyReviewRoleDto["role"]> = {
    schemaVersion: "vantage-business-role/v1",
    primaryRole: "Finance lead",
    responsibilities: ["Forecast cash flow"],
    priorities: ["Extend runway"],
    confirmedBy: "person",
    companyId: "1",
    revision: 3,
    confirmed: true,
};
const confirmName = "These are my current responsibilities and priorities.";

function openForm(current: typeof role | null, save = jest.fn(async () => {})) {
    renderWithLocale(
        <ReviewBusinessRoleForm role={current} disabled={false} onSave={save} />,
        "en"
    );
    fireEvent.click(
        screen.getByRole("button", { name: current ? "Change your role" : "Set your role" })
    );
    return save;
}

describe("your role", () => {
    it("starts as not set, without inferring a role, and opens a blank form on request", () => {
        renderWithLocale(
            <ReviewBusinessRoleForm role={null} disabled={false} onSave={jest.fn()} />,
            "en"
        );
        expect(screen.getByText("Not set yet.")).toBeInTheDocument();
        expect(screen.queryByLabelText("Primary business role")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Set your role" }));
        expect(screen.getByLabelText("Primary business role")).toHaveValue("");
        expect(screen.getByLabelText("Responsibilities")).toHaveValue("");
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(screen.getByText("Not set yet.")).toBeInTheDocument();
    });

    it("shows a saved role with its lists, and None for an empty one", () => {
        renderWithLocale(
            <ReviewBusinessRoleForm
                role={{ ...role, priorities: [] }}
                disabled={false}
                onSave={jest.fn()}
            />,
            "en"
        );
        expect(screen.getByText("Finance lead")).toBeInTheDocument();
        expect(screen.getByText("Forecast cash flow")).toBeInTheDocument();
        expect(screen.getByText("None")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Change your role" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "Clear your role" })).toBeEnabled();
    });

    it("requires confirmation and sends normalized explicit fields", () => {
        const save = openForm(null);
        fireEvent.change(screen.getByLabelText("Primary business role"), {
            target: { value: " Finance lead " },
        });
        fireEvent.change(screen.getByLabelText("Responsibilities"), {
            target: { value: " Cash flow \n\n Forecasting " },
        });
        fireEvent.change(screen.getByLabelText("Priorities"), {
            target: { value: " Extend runway " },
        });
        const button = screen.getByRole("button", { name: "Confirm and save" });
        expect(button).toBeDisabled();
        fireEvent.click(screen.getByRole("checkbox", { name: confirmName }));
        fireEvent.click(button);
        expect(save).toHaveBeenCalledWith({
            primaryRole: "Finance lead",
            responsibilities: ["Cash flow", "Forecasting"],
            priorities: ["Extend runway"],
            confirmed: true,
        });
    });

    it("keeps line breaks while typing a list", () => {
        openForm(role);
        fireEvent.change(screen.getByLabelText("Responsibilities"), {
            target: { value: "Forecast cash flow\n" },
        });
        expect(screen.getByLabelText("Responsibilities")).toHaveValue("Forecast cash flow\n");
    });

    it("resets confirmation when responsibilities change and needs a change to save", () => {
        openForm(role);
        expect(screen.getByLabelText("Primary business role")).toHaveValue("Finance lead");
        fireEvent.click(screen.getByRole("checkbox", { name: confirmName }));
        expect(screen.getByRole("button", { name: "Confirm and save" })).toBeDisabled();
        fireEvent.change(screen.getByLabelText("Responsibilities"), {
            target: { value: "New responsibility" },
        });
        expect(screen.getByRole("checkbox", { name: confirmName })).not.toBeChecked();
        expect(screen.getByRole("button", { name: "Confirm and save" })).toBeDisabled();
        fireEvent.click(screen.getByRole("checkbox", { name: confirmName }));
        expect(screen.getByRole("button", { name: "Confirm and save" })).toBeEnabled();
    });

    it.each([
        ["too many responsibilities", "Responsibilities", Array<string>(9).fill("work").join("\n")],
        ["an overlong priority", "Priorities", "x".repeat(161)],
    ])("prevents saving %s", (_name, label, value) => {
        openForm(role);
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
        fireEvent.click(screen.getByRole("checkbox", { name: confirmName }));
        expect(screen.getByRole("button", { name: "Confirm and save" })).toBeDisabled();
    });

    it("clears the saved role only after confirming the dialog", () => {
        const save = jest.fn(async () => {});
        renderWithLocale(
            <ReviewBusinessRoleForm role={role} disabled={false} onSave={save} />,
            "en"
        );
        fireEvent.click(screen.getByRole("button", { name: "Clear your role" }));
        expect(save).not.toHaveBeenCalled();
        expect(screen.getByRole("dialog")).toHaveTextContent("Clear your business role?");
        fireEvent.click(screen.getByTestId("confirm-accept"));
        expect(save).toHaveBeenCalledWith(null);
    });

    it("allows cancelling role deletion", () => {
        const save = jest.fn();
        renderWithLocale(
            <ReviewBusinessRoleForm role={role} disabled={false} onSave={save} />,
            "en"
        );
        fireEvent.click(screen.getByRole("button", { name: "Clear your role" }));
        fireEvent.click(screen.getByTestId("confirm-cancel"));
        expect(save).not.toHaveBeenCalled();
    });

    it("disables every field and action while a change is saving", () => {
        const { rerender } = renderWithLocale(
            <ReviewBusinessRoleForm role={role} disabled={false} onSave={jest.fn()} />,
            "en"
        );
        fireEvent.click(screen.getByRole("button", { name: "Change your role" }));
        expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
        rerender(<ReviewBusinessRoleForm role={role} disabled={true} onSave={jest.fn()} />);
        expect(screen.getByLabelText("Primary business role")).toBeDisabled();
        expect(screen.getByLabelText("Responsibilities")).toBeDisabled();
        expect(screen.getByLabelText("Priorities")).toBeDisabled();
        expect(screen.getByRole("checkbox", { name: confirmName })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Confirm and save" })).toBeDisabled();
        // Cancel waits too: a save that fails comes back to the form, not to nothing.
        expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
        rerender(<ReviewBusinessRoleForm role={role} disabled={false} onSave={jest.fn()} />);
        expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    });

    it("offers no change to someone who cannot edit their role", () => {
        renderWithLocale(
            <ReviewBusinessRoleForm role={role} disabled readOnly onSave={jest.fn()} />,
            "en"
        );
        expect(screen.getByText("Finance lead")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Change your role" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Clear your role" })).not.toBeInTheDocument();
    });
});
