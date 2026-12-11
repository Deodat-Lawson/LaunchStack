/** @jest-environment jsdom */

/**
 * The screens show every contact route research found: a decision maker
 * with no email yet is a person marked "No email yet" (never selectable for
 * outreach), People can filter by it, and the company page lists the other
 * ways to reach a company — call, open, or read — each cited, with who
 * decides by title. Nothing shows when there is nothing to show.
 */
import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";

import type {
    CompanyDetail,
    EvidenceItem,
    PersonRow,
} from "~/app/employer/tools/growth/prospects/api";

const mockPeople = jest.fn();
jest.mock("~/app/employer/tools/growth/prospects/api", () => ({
    prospectsApi: {
        people: (...args: unknown[]) => mockPeople(...args),
        // People preloads the Companies list for the switch back to it.
        companies: async () => ({ rows: [], total: 0 }),
    },
}));
jest.mock("~/app/employer/tools/growth/prospects/_lib/context", () => ({
    useProspects: () => ({ segmentId: "seg-1", href: (path = "") => `/prospects${path}` }),
}));
jest.mock("~/components/tool-app/ToolLink", () => ({
    ToolLink: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
        <a href={href} {...rest}>
            {children}
        </a>
    ),
}));

import {
    EMAIL_STATUSES,
    EmailStatus,
    canOutreach,
} from "~/app/employer/tools/growth/prospects/_components/EmailStatus";
import {
    OtherRoutes,
    hasOtherRoutes,
} from "~/app/employer/tools/growth/prospects/_components/OtherRoutes";
import { PeopleScreen } from "~/app/employer/tools/growth/prospects/_screens/PeopleScreen";
import { copy } from "~/i18n/copy";
import { renderWithLocale } from "~/i18n/testing/render";

const evidence: EvidenceItem[] = [
    {
        n: 1,
        title: "Leadership page",
        url: "https://globot.example/about/team",
        host: "globot.example/about/team",
        quote: "Fleet Manager: on request",
        sourceId: null,
    },
    {
        n: 2,
        title: "Contact page lists the switchboard",
        url: "https://globot.example/contact",
        host: "globot.example/contact",
        quote: "Call us on +31 10 123 4567",
        sourceId: null,
    },
];

const reach: Pick<CompanyDetail, "otherRoutes" | "whoDecides" | "evidence"> = {
    evidence,
    otherRoutes: [
        {
            id: "rel-1:route:1",
            kind: "phone",
            label: "Phone",
            value: "+31 (0)10 123 4567",
            href: "tel:+31101234567",
            cites: [2],
            labelCopy: copy("growth.server.contact.phone"),
        },
        {
            id: "rel-1:route:2",
            kind: "page",
            label: "Contact page",
            value: "https://globot.example/contact",
            href: "https://globot.example/contact",
            cites: [2],
            labelCopy: copy("growth.server.contact.page"),
        },
        {
            id: "rel-1:route:5",
            kind: "text",
            label: "chartering desk",
            value: "Mon–Fri 08:00–17:00 CET",
            href: null,
            cites: [1],
        },
    ],
    whoDecides: [
        { title: "Fleet Manager", cites: [1] },
        { title: "Chief Commercial Officer", cites: [] },
    ],
};

describe("No email yet", () => {
    it("is a status of its own, last in the filter, never ready for outreach", () => {
        expect(EMAIL_STATUSES.at(-1)).toBe("none");
        expect(canOutreach("none")).toBe(false);
        render(<EmailStatus status="none" />);
        const chip = screen.getByText("No email yet");
        expect(chip).toHaveAttribute(
            "title",
            "Named on the company's own pages, with no published email. Reach them through the other routes on the company page."
        );
    });

    it("reads in Chinese", () => {
        renderWithLocale(<EmailStatus status="none" />, "zh-CN");
        expect(screen.getByText("暂无邮箱")).toBeInTheDocument();
    });
});

describe("Other ways to reach them", () => {
    it("calls a number, opens a page and reads the rest, each with its evidence", () => {
        render(<OtherRoutes company={reach} />);
        const call = screen.getByRole("link", { name: "+31 (0)10 123 4567" });
        expect(call).toHaveAttribute("href", "tel:+31101234567");
        expect(call).not.toHaveAttribute("target");
        const page = screen.getByRole("link", { name: "globot.example/contact" });
        expect(page).toHaveAttribute("href", "https://globot.example/contact");
        expect(page).toHaveAttribute("target", "_blank");
        expect(page).toHaveAttribute("rel", "noreferrer");
        expect(screen.getByText("Mon–Fri 08:00–17:00 CET")).toBeInTheDocument();
        expect(screen.getByText("chartering desk")).toBeInTheDocument();
        expect(
            screen.getAllByRole("button", {
                name: "Evidence 2: Contact page lists the switchboard",
            })
        ).toHaveLength(2);
        expect(screen.getAllByRole("button", { name: "Evidence 1: Leadership page" })).toHaveLength(
            2
        );
    });

    it("says who decides by title in one line", () => {
        render(<OtherRoutes company={reach} />);
        const line = screen.getByText("Who decides").closest("p")!;
        expect(line.textContent).toBe("Who decides Fleet Manager1, Chief Commercial Officer");
    });

    it("words the site reader's route names and the line in Chinese", () => {
        renderWithLocale(<OtherRoutes company={reach} />, "zh-CN");
        expect(screen.getByText("电话")).toBeInTheDocument();
        expect(screen.getByText("联系页面")).toBeInTheDocument();
        expect(screen.getByText("chartering desk")).toBeInTheDocument();
        const line = screen.getByText("决策人").closest("p")!;
        expect(line.textContent).toBe("决策人 Fleet Manager1、Chief Commercial Officer");
    });

    it("shows nothing when research found no other route and no title", () => {
        const none = { evidence, otherRoutes: [], whoDecides: [] };
        expect(hasOtherRoutes(none)).toBe(false);
        const { container } = render(<OtherRoutes company={none} />);
        expect(container).toBeEmptyDOMElement();
        expect(hasOtherRoutes({ otherRoutes: [], whoDecides: reach.whoDecides })).toBe(true);
    });
});

describe("People with a named decision maker", () => {
    const person = (over: Partial<PersonRow>): PersonRow => ({
        id: "rel-1:0",
        companyId: "rel-1",
        companyName: "Globot Shipping",
        name: "chartering",
        initials: "C",
        title: "chartering desk email",
        seniority: "—",
        email: "chartering@globot.example",
        emailStatus: "found",
        source: "Dossier",
        sourceUrl: null,
        blockedReason: null,
        ...over,
    });

    beforeEach(() => {
        mockPeople.mockReset();
        mockPeople.mockResolvedValue({
            people: [
                person({}),
                person({
                    id: "rel-1:dm:0",
                    name: "Anna de Wit",
                    initials: "AD",
                    title: "Head of Chartering",
                    email: null,
                    emailStatus: "none",
                }),
            ],
        });
    });

    it("lists them with no email, not selectable, and filters by No email yet", async () => {
        render(<PeopleScreen />);
        const row = (await screen.findByText("Anna de Wit")).closest("tr")!;
        expect(within(row).getByText("No email yet")).toBeInTheDocument();
        expect(within(row).getByText("—")).toBeInTheDocument();
        expect(within(row).getByRole("checkbox", { name: "Select Anna de Wit" })).toBeDisabled();
        const ready = screen.getByText("chartering").closest("tr")!;
        expect(within(ready).getByRole("checkbox")).toBeEnabled();
        // Two people, one ready for outreach.
        expect(
            screen.getByText("2 across the segment's companies · 1 ready for outreach")
        ).toBeInTheDocument();

        await act(async () => fireEvent.click(screen.getByRole("radio", { name: "No email yet" })));
        await waitFor(() =>
            expect(mockPeople).toHaveBeenLastCalledWith({
                segmentId: "seg-1",
                q: undefined,
                status: "none",
            })
        );
    });
});
