/** @jest-environment jsdom */
import type React from "react";
import * as mockReact from "react";
import { createHash, webcrypto } from "node:crypto";
import { TextEncoder } from "node:util";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { toast } from "sonner";
import { renderWithLocale } from "~/i18n/testing/render";
import { ContextScreen } from "~/app/employer/tools/vantage/_screens/ContextScreen";
import {
    weeklyReviewApi,
    type WeeklyReviewContextDto,
    type WeeklyReviewRoleDto,
} from "~/app/employer/tools/vantage/api";
import { v2Api, type V2Settings } from "~/app/employer/tools/vantage/v2-api";

jest.mock("sonner", () => ({
    toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }),
}));
jest.mock("~/app/employer/tools/vantage/v2-api", () => ({
    v2Api: { settings: jest.fn(), saveSettings: jest.fn() },
}));

jest.mock("~/components/ui/select", () => {
    const SelectItem = ({ value, children }: { value: string; children: React.ReactNode }) => (
        <option value={value}>{children}</option>
    );
    return {
        Select: ({
            children,
            value,
            onValueChange,
            disabled,
        }: {
            children: React.ReactNode;
            value?: string;
            onValueChange: (value: string) => void;
            disabled?: boolean;
        }) => {
            const elements = mockReact.Children.toArray(children) as React.ReactElement<{
                id?: string;
                children?: React.ReactNode;
            }>[];
            return (
                <select
                    id={elements[0]?.props.id}
                    value={value ?? ""}
                    disabled={disabled}
                    onChange={event => onValueChange(event.target.value)}
                >
                    <option value="" />
                    {elements[1]?.props.children}
                </select>
            );
        },
        SelectTrigger: () => null,
        SelectValue: () => null,
        SelectContent: () => null,
        SelectItem,
    };
});

const pin = {
    version: "22",
    expectedParentHash: "a".repeat(64),
    qualification: "Reviewed",
    requiredUnits: [{ id: "one", start: 0, end: 5, excerptHash: "b".repeat(64) }],
};
const confirmName = "These are my current responsibilities and priorities.";
const topicsUrl = "/api/vantage/reviews/context/topics";
const analyst = { id: "analyst", name: "Analyst", role: "Research lead" };
const writer = { id: "writer", name: "Writer", role: "Drafts replies" };
const idle = {
    lastHeartbeat: null,
    currentTask: null,
    currentTasks: [],
    queue: [],
    recentOutcomes: [],
};
type TopicFixture = {
    id: string;
    title: string;
    status: "active" | "closed";
    openQuestions: string[];
    decisionChangers: string[];
    keywords: string[];
    people: string[];
    metrics: string[];
    watches: string[];
    revision: number;
};
const activationId = "11111111-1111-4111-8111-111111111111";
const pricingId = "22222222-2222-4222-8222-222222222222";
const topic = (changes: Partial<TopicFixture> = {}): TopicFixture => ({
    id: activationId,
    title: "Activation",
    status: "active",
    openQuestions: ["Why do teams stall before their first invoice?"],
    decisionChangers: [],
    keywords: [],
    people: ["Maya"],
    metrics: [],
    watches: ["202", "404"],
    revision: 1,
    ...changes,
});

let context: WeeklyReviewContextDto;
let roleContext: WeeklyReviewRoleDto;
let version: number;
let settings: V2Settings;
let topics: TopicFixture[];
let topicsFail: boolean;
let topicWrite: jest.Mock<{ status: number; body: unknown }, [string, Record<string, unknown>]>;
const fetchMock = jest.fn();

function reply(body: unknown, status = 200) {
    return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

type ToastOptions = {
    description?: string;
    action?: { label: string; onClick: () => void };
};

/** The last plain toast (the one an Undo rides on): its words and its options. */
function lastToast() {
    const call = jest.mocked(toast).mock.calls.at(-1) as unknown as
        | [string, ToastOptions]
        | undefined;
    if (!call) throw new Error("no toast was shown");
    return { message: call[0], options: call[1] };
}

beforeEach(() => {
    jest.restoreAllMocks();
    jest.mocked(toast).mockClear();
    jest.mocked(toast.success).mockClear();
    jest.mocked(toast.error).mockClear();
    version = 3;
    context = {
        enabled: true,
        scopedEvidenceEnabled: true,
        canConfigure: true,
        documents: [
            { id: "101", title: "Architecture", category: "plan" },
            { id: "202", title: "Customer findings", category: "research" },
            { id: "303", title: "Finance", category: "finance" },
            { id: "404", title: "Roadmap", category: "plan" },
        ],
        policy: {
            architecture_document_id: "101",
            required_document_ids: ["202"],
            required_source_scopes: { "101": pin, "202": pin },
            version: 2,
            hasHiddenSources: false,
        },
        preferences: {
            star_document_ids: ["303"],
            star_source_scopes: { "303": pin },
            version,
            hasHiddenSources: false,
        },
    };
    roleContext = {
        enabled: true,
        canEdit: true,
        version,
        role: {
            schemaVersion: "vantage-business-role/v1",
            primaryRole: "Finance lead",
            responsibilities: ["Cash flow"],
            priorities: [],
            confirmedBy: "person",
            companyId: "1",
            revision: 3,
            confirmed: true,
        },
    };
    settings = {
        goals: ["Find why teams stall.", "Land Acme."],
        personaIds: ["analyst"],
        personas: [analyst, writer],
    };
    topics = [];
    topicsFail = false;
    topicWrite = jest.fn((_method: string, body: Record<string, unknown>) => ({
        status: 200,
        body: {
            id: typeof body.id === "string" ? body.id : "33333333-3333-4333-8333-333333333333",
            revision: 1,
        },
    }));
    fetchMock.mockReset().mockImplementation((input: string, init?: RequestInit) => {
        const method = (init?.method ?? "GET").toUpperCase();
        if (input === topicsUrl) {
            if (method === "GET")
                return topicsFail
                    ? reply({ error: "review_unavailable" }, 500)
                    : reply({
                          topics,
                          documents: context.documents.map(({ id, title }) => ({ id, title })),
                          canEdit: true,
                      });
            const result = topicWrite(method, JSON.parse(init?.body as string) as never);
            return reply(result.body, result.status);
        }
        if (input.endsWith("/heartbeat")) return reply(method === "GET" ? idle : {});
        return reply({ error: "not_found" }, 404);
    });
    Object.defineProperty(globalThis, "fetch", {
        configurable: true,
        writable: true,
        value: fetchMock,
    });
    jest.mocked(v2Api.settings)
        .mockReset()
        .mockImplementation(async () => settings);
    jest.mocked(v2Api.saveSettings)
        .mockReset()
        .mockImplementation(async input => (settings = { ...settings, ...input }));
    jest.spyOn(weeklyReviewApi, "context").mockImplementation(async () => ({
        ...context,
        preferences: context.preferences ? { ...context.preferences, version } : null,
    }));
    jest.spyOn(weeklyReviewApi, "role").mockImplementation(async () => ({
        ...roleContext,
        version,
    }));
    jest.spyOn(weeklyReviewApi, "list").mockRejectedValue(Error("Context must not load reports"));
    jest.spyOn(weeklyReviewApi, "get").mockRejectedValue(Error("Context must not load reports"));
    jest.spyOn(weeklyReviewApi, "savePolicy").mockImplementation(async input => {
        context = {
            ...context,
            policy: {
                ...context.policy!,
                architecture_document_id: input.architectureDocumentId,
                required_document_ids: input.requiredDocumentIds,
                required_source_scopes: input.requiredSourceScopes ?? {},
                version: input.expectedVersion + 1,
            },
        };
        return { version: input.expectedVersion + 1 };
    });
    jest.spyOn(weeklyReviewApi, "saveStars").mockImplementation(async input => {
        expect(input.expectedVersion).toBe(version);
        version++;
        context = {
            ...context,
            preferences: {
                ...context.preferences!,
                star_document_ids: input.starDocumentIds,
                star_source_scopes: input.starSourceScopes ?? {},
                version,
            },
        };
        return { version };
    });
    jest.spyOn(weeklyReviewApi, "saveRole").mockImplementation(async input => {
        expect(input.expectedVersion).toBe(version);
        version++;
        return { role: roleContext.role, version };
    });
});

beforeAll(() => {
    Object.defineProperty(globalThis.crypto, "subtle", {
        configurable: true,
        value: webcrypto.subtle,
    });
    Object.defineProperty(globalThis, "TextEncoder", { configurable: true, value: TextEncoder });
});

const region = (name: string) => screen.getByRole("region", { name });
/** How many times the topics list has been read (a GET has no init). */
const topicReads = () =>
    fetchMock.mock.calls.filter(([url, init]) => url === topicsUrl && !init).length;

async function renderContext() {
    renderWithLocale(<ContextScreen week="2026-11-12" />, "en");
    await screen.findByRole("heading", { name: "Company documents" });
    await waitFor(() => expect(screen.queryByText("Loading your topics…")).not.toBeInTheDocument());
}

/** Star a document from the picker and wait until the save has been read back. */
async function star(title: string) {
    fireEvent.click(screen.getByRole("button", { name: "Star a document" }));
    const picker = screen.getByRole("group", { name: "Star a document" });
    fireEvent.click(within(picker).getByRole("checkbox", { name: title }));
    fireEvent.click(within(picker).getByRole("button", { name: "Save starred documents" }));
    await waitFor(() =>
        expect(screen.queryByRole("group", { name: "Star a document" })).not.toBeInTheDocument()
    );
    await waitFor(() =>
        expect(screen.getByRole("button", { name: "Star a document" })).toBeEnabled()
    );
}

describe("Context", () => {
    it("loads without report calls and shows every list open", async () => {
        await renderContext();
        expect(screen.getByRole("heading", { level: 1, name: "Context" })).toBeInTheDocument();
        for (const name of [
            "Topics you follow",
            "Your role",
            "Company documents",
            "Your starred documents",
        ])
            expect(screen.getByRole("heading", { name })).toBeInTheDocument();
        const company = region("Company documents");
        expect(within(company).getByText("Architecture")).toBeInTheDocument();
        expect(
            within(company).getByText("Company architecture · chosen passages only")
        ).toBeInTheDocument();
        expect(within(company).getByText("Customer findings")).toBeInTheDocument();
        expect(within(company).getAllByText("v22")).toHaveLength(2);
        expect(company).toHaveTextContent("Set by an admin, for everyone’s brief.");
        const stars = region("Your starred documents");
        expect(stars).toHaveTextContent("1 of 8");
        expect(within(stars).getByText("Finance")).toBeInTheDocument();
        expect(within(region("Your role")).getByText("Finance lead")).toBeInTheDocument();
        expect(screen.getByText("No topics yet.")).toBeInTheDocument();
        expect(screen.queryByLabelText("Source to inspect")).not.toBeInTheDocument();
        expect(screen.queryByRole("heading", { name: "Your goals" })).not.toBeInTheDocument();
        expect(weeklyReviewApi.list).not.toHaveBeenCalled();
        expect(weeklyReviewApi.get).not.toHaveBeenCalled();
        expect(v2Api.settings).not.toHaveBeenCalled();
    });

    it("starts with nothing chosen: no company documents, no role, no stars", async () => {
        roleContext = { ...roleContext, role: null };
        context = {
            ...context,
            policy: null,
            preferences: { ...context.preferences!, star_document_ids: [], star_source_scopes: {} },
        };
        await renderContext();
        expect(screen.getByText("No company documents yet.")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Choose documents" })).toBeEnabled();
        expect(screen.getByText("Not set yet.")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Set your role" })).toBeEnabled();
        expect(
            screen.getByText("None yet. A star brings a document into your brief only.")
        ).toBeInTheDocument();
        expect(
            screen.queryByRole("button", { name: "Limit a document to certain passages" })
        ).not.toBeInTheDocument();
    });

    it("says when Context could not load and tries again", async () => {
        jest.spyOn(weeklyReviewApi, "context").mockRejectedValueOnce(Error("review_unavailable"));
        renderWithLocale(<ContextScreen week="2026-11-12" />, "en");
        const alert = await screen.findByRole("alert");
        expect(alert).toHaveTextContent("This action could not be completed.");
        expect(alert).not.toHaveTextContent("review_unavailable");
        fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
        expect(
            await screen.findByRole("heading", { name: "Company documents" })
        ).toBeInTheDocument();
    });

    it("says when weekly briefs are off", async () => {
        context = { ...context, enabled: false };
        renderWithLocale(<ContextScreen week="2026-11-12" />, "en");
        expect(
            await screen.findByText(
                "Context is unavailable while weekly briefs are turned off for this workspace."
            )
        ).toBeInTheDocument();
        expect(
            screen.queryByRole("heading", { name: "Company documents" })
        ).not.toBeInTheDocument();
    });
});

describe("company and starred documents", () => {
    it("saves company documents and keeps the scopes of the documents still chosen", async () => {
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name: "Change company documents" }));
        const editor = screen.getByRole("group", { name: "Company documents" });
        expect(within(editor).getByLabelText("Company architecture")).toHaveValue("101");
        expect(
            within(editor).queryByRole("checkbox", { name: "Architecture" })
        ).not.toBeInTheDocument();
        const save = within(editor).getByRole("button", { name: "Save company documents" });
        expect(save).toBeDisabled();
        fireEvent.click(within(editor).getByRole("checkbox", { name: "Roadmap" }));
        fireEvent.click(save);
        await waitFor(() =>
            expect(weeklyReviewApi.savePolicy).toHaveBeenCalledWith({
                expectedVersion: 2,
                architectureDocumentId: "101",
                requiredDocumentIds: ["202", "404"],
                requiredSourceScopes: { "101": pin, "202": pin },
            })
        );
        await waitFor(() =>
            expect(
                screen.queryByRole("group", { name: "Company documents" })
            ).not.toBeInTheDocument()
        );
        expect(within(region("Company documents")).getByText("Roadmap")).toBeInTheDocument();
        expect(toast.success).toHaveBeenCalledWith("Company documents saved");
    });

    it("takes a document off the required list when it becomes the architecture", async () => {
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name: "Change company documents" }));
        const editor = screen.getByRole("group", { name: "Company documents" });
        fireEvent.change(within(editor).getByLabelText("Company architecture"), {
            target: { value: "202" },
        });
        expect(
            within(editor).queryByRole("checkbox", { name: "Customer findings" })
        ).not.toBeInTheDocument();
        fireEvent.click(within(editor).getByRole("button", { name: "Save company documents" }));
        await waitFor(() =>
            expect(weeklyReviewApi.savePolicy).toHaveBeenCalledWith({
                expectedVersion: 2,
                architectureDocumentId: "202",
                requiredDocumentIds: [],
                requiredSourceScopes: { "202": pin },
            })
        );
    });

    it("stars and removes documents, keeping the scopes of the stars kept", async () => {
        await renderContext();
        await star("Roadmap");
        expect(weeklyReviewApi.saveStars).toHaveBeenCalledWith({
            expectedVersion: 3,
            starDocumentIds: ["303", "404"],
            starSourceScopes: { "303": pin },
        });
        expect(within(region("Your starred documents")).getByText("Roadmap")).toBeInTheDocument();
        expect(region("Your starred documents")).toHaveTextContent("2 of 8");
        fireEvent.click(
            screen.getByRole("button", { name: "Remove Finance from your starred documents" })
        );
        await waitFor(() =>
            expect(weeklyReviewApi.saveStars).toHaveBeenLastCalledWith({
                expectedVersion: 4,
                starDocumentIds: ["404"],
                starSourceScopes: {},
            })
        );
        // The star saved with a plain "saved"; the removal says so with an Undo.
        expect(toast.success).toHaveBeenCalledTimes(1);
        expect(toast.success).toHaveBeenCalledWith("Starred documents saved");
        await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
        expect(lastToast().message).toBe("Removed from your starred documents");
    });

    it("unstars at once and Undo stars it again where it was, with its passage limit", async () => {
        context = {
            ...context,
            preferences: {
                ...context.preferences!,
                star_document_ids: ["303", "404"],
                star_source_scopes: { "303": pin },
            },
        };
        await renderContext();
        const finance = within(region("Your starred documents"))
            .getByText("Finance")
            .closest("li")!;
        // Limited to passages: the row shows the version it reads beside its remove control.
        expect(within(finance).getByText("v22")).toBeInTheDocument();
        expect(
            within(finance).getByText("Your brief only · chosen passages only")
        ).toBeInTheDocument();
        fireEvent.click(
            within(finance).getByRole("button", {
                name: "Remove Finance from your starred documents",
            })
        );
        await waitFor(() =>
            expect(weeklyReviewApi.saveStars).toHaveBeenCalledWith({
                expectedVersion: 3,
                starDocumentIds: ["404"],
                starSourceScopes: {},
            })
        );
        await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
        const { message, options } = lastToast();
        expect(message).toBe("Removed from your starred documents");
        expect(options.description).toBe("Finance");
        expect(options.action?.label).toBe("Undo");
        expect(toast.success).not.toHaveBeenCalled();
        await waitFor(() =>
            expect(
                within(region("Your starred documents")).queryByText("Finance")
            ).not.toBeInTheDocument()
        );
        act(() => options.action!.onClick());
        await waitFor(() =>
            expect(weeklyReviewApi.saveStars).toHaveBeenLastCalledWith({
                expectedVersion: 4,
                starDocumentIds: ["303", "404"],
                starSourceScopes: { "303": pin },
            })
        );
        const restored = (
            await within(region("Your starred documents")).findByText("Finance")
        ).closest("li")!;
        expect(within(restored).getByText("v22")).toBeInTheDocument();
        expect(region("Your starred documents")).toHaveTextContent("2 of 8");
        expect(toast.error).not.toHaveBeenCalled();
    });

    it("says when an Undo cannot star a document again, and tries again on request", async () => {
        await renderContext();
        fireEvent.click(
            screen.getByRole("button", { name: "Remove Finance from your starred documents" })
        );
        await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
        const undo = lastToast().options.action!;
        // A star this viewer can no longer see would be dropped by a save: refuse it.
        const visible = context.preferences!;
        context = { ...context, preferences: { ...visible, hasHiddenSources: true } };
        act(() => undo.onClick());
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
        const [text, failure] = jest.mocked(toast.error).mock.calls[0] as unknown as [
            string,
            ToastOptions,
        ];
        expect(text).toBe(
            "Some configured documents are not visible to you. Ask an administrator to update this selection."
        );
        expect(failure.description).toBe("Finance");
        expect(failure.action?.label).toBe("Try again");
        expect(weeklyReviewApi.saveStars).toHaveBeenCalledTimes(1);
        context = { ...context, preferences: visible };
        act(() => failure.action!.onClick());
        await waitFor(() =>
            expect(weeklyReviewApi.saveStars).toHaveBeenLastCalledWith({
                expectedVersion: 4,
                starDocumentIds: ["303"],
                starSourceScopes: { "303": pin },
            })
        );
        expect(
            await within(region("Your starred documents")).findByText("Finance")
        ).toBeInTheDocument();
    });

    it("lists the required documents a viewer can read when the architecture is hidden from them", async () => {
        context = {
            ...context,
            policy: {
                ...context.policy!,
                architecture_document_id: null,
                required_document_ids: ["202"],
                required_source_scopes: { "202": pin },
                hasHiddenSources: true,
            },
        };
        await renderContext();
        const company = region("Company documents");
        expect(within(company).getByText("Customer findings")).toBeInTheDocument();
        expect(within(company).getByText("Required · chosen passages only")).toBeInTheDocument();
        const hidden = within(company).getByText("Not visible to you").closest("li")!;
        expect(within(hidden).getByText("Company architecture")).toBeInTheDocument();
        expect(company).toHaveTextContent("Set by an admin, for everyone’s brief.");
        expect(within(company).queryByText("No company documents yet.")).not.toBeInTheDocument();
        expect(
            within(company).queryByRole("button", { name: "Choose documents" })
        ).not.toBeInTheDocument();
        expect(
            within(company).queryByRole("button", { name: "Change company documents" })
        ).not.toBeInTheDocument();
    });

    it("tells a member who sets the company documents instead of calling them unset", async () => {
        // The server sends members no policy at all, chosen or not.
        context = { ...context, canConfigure: false, policy: null };
        await renderContext();
        const company = region("Company documents");
        expect(company).toHaveTextContent(
            "Set by an admin for everyone’s brief. Only admins can see the list."
        );
        expect(within(company).queryByText("No company documents yet.")).not.toBeInTheDocument();
        expect(company).not.toHaveTextContent("Ask an admin to choose them.");
        expect(within(company).queryByRole("button")).not.toBeInTheDocument();
    });

    it("keeps Cancel waiting while documents save, so a failed save keeps the draft", async () => {
        const policySave = deferred<{ version: number }>();
        const starsSave = deferred<{ version: number }>();
        jest.spyOn(weeklyReviewApi, "savePolicy").mockImplementationOnce(() => policySave.promise);
        jest.spyOn(weeklyReviewApi, "saveStars").mockImplementationOnce(() => starsSave.promise);
        await renderContext();

        fireEvent.click(screen.getByRole("button", { name: "Change company documents" }));
        const editor = within(screen.getByRole("group", { name: "Company documents" }));
        fireEvent.click(editor.getByRole("checkbox", { name: "Roadmap" }));
        fireEvent.click(editor.getByRole("button", { name: "Save company documents" }));
        await waitFor(() => expect(editor.getByRole("button", { name: "Cancel" })).toBeDisabled());
        policySave.reject(Error("review_unavailable"));
        expect(await within(region("Company documents")).findByRole("alert")).toHaveTextContent(
            "This action could not be completed."
        );
        expect(editor.getByRole("button", { name: "Cancel" })).toBeEnabled();
        expect(editor.getByRole("checkbox", { name: "Roadmap" })).toBeChecked();

        fireEvent.click(screen.getByRole("button", { name: "Star a document" }));
        const picker = within(screen.getByRole("group", { name: "Star a document" }));
        fireEvent.click(picker.getByRole("checkbox", { name: "Roadmap" }));
        fireEvent.click(picker.getByRole("button", { name: "Save starred documents" }));
        await waitFor(() => expect(picker.getByRole("button", { name: "Cancel" })).toBeDisabled());
        starsSave.reject(Error("review_unavailable"));
        expect(
            await within(region("Your starred documents")).findByRole("alert")
        ).toHaveTextContent("This action could not be completed.");
        expect(picker.getByRole("button", { name: "Cancel" })).toBeEnabled();
        expect(picker.getByRole("checkbox", { name: "Roadmap" })).toBeChecked();
    });

    it("refreshes shared preference versions after saving stars and role", async () => {
        await renderContext();
        await star("Roadmap");
        await waitFor(() => expect(weeklyReviewApi.role).toHaveBeenCalledTimes(2));
        fireEvent.click(screen.getByRole("button", { name: "Change your role" }));
        fireEvent.change(screen.getByLabelText("Responsibilities"), {
            target: { value: "Forecasting" },
        });
        fireEvent.click(screen.getByRole("checkbox", { name: confirmName }));
        fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
        await waitFor(() =>
            expect(weeklyReviewApi.saveRole).toHaveBeenCalledWith(
                expect.objectContaining({
                    expectedVersion: 4,
                    responsibilities: ["Forecasting"],
                    confirmed: true,
                })
            )
        );
        await waitFor(() => expect(weeklyReviewApi.context).toHaveBeenCalledTimes(3));
        await waitFor(() =>
            expect(screen.getByRole("button", { name: "Star a document" })).toBeEnabled()
        );
        await star("Customer findings");
        expect(weeklyReviewApi.saveStars).toHaveBeenLastCalledWith(
            expect.objectContaining({ expectedVersion: 5 })
        );
    });

    it("honors hidden configuration and current editing capabilities", async () => {
        context = {
            ...context,
            canConfigure: false,
            preferences: { ...context.preferences!, hasHiddenSources: true },
            policy: { ...context.policy!, hasHiddenSources: true },
        };
        roleContext = { ...roleContext, canEdit: false };
        await renderContext();
        expect(
            screen.queryByRole("button", { name: "Change company documents" })
        ).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Star a document" })).toBeDisabled();
        expect(
            screen.getByRole("button", { name: "Remove Finance from your starred documents" })
        ).toBeDisabled();
        expect(
            screen.getAllByText(/Some configured sources are currently inaccessible/)
        ).toHaveLength(2);
        expect(screen.queryByRole("button", { name: "Change your role" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Clear your role" })).not.toBeInTheDocument();
        expect(screen.getByText("Your role is read-only.")).toBeInTheDocument();
    });

    it("keeps a failed save actionable and shows a plain localized error", async () => {
        jest.spyOn(weeklyReviewApi, "saveStars").mockRejectedValue(
            Error("stale_context_preferences")
        );
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name: "Star a document" }));
        const picker = screen.getByRole("group", { name: "Star a document" });
        fireEvent.click(within(picker).getByRole("checkbox", { name: "Roadmap" }));
        fireEvent.click(within(picker).getByRole("button", { name: "Save starred documents" }));
        const alert = await screen.findByRole("alert");
        expect(alert).toHaveTextContent(
            "These settings changed in another tab. Reload Context before saving again."
        );
        expect(alert).not.toHaveTextContent("stale_context_preferences");
        expect(screen.getByRole("button", { name: "Save starred documents" })).toBeEnabled();
    });

    it("caps stars at eight while allowing deselection", async () => {
        context = {
            ...context,
            documents: Array.from({ length: 9 }, (_, index) => ({
                id: String(index + 1),
                title: `Document ${index + 1}`,
                category: "plan",
            })),
            preferences: {
                ...context.preferences!,
                star_document_ids: Array.from({ length: 8 }, (_, index) => String(index + 1)),
                star_source_scopes: {},
            },
        };
        await renderContext();
        expect(region("Your starred documents")).toHaveTextContent("8 of 8");
        fireEvent.click(screen.getByRole("button", { name: "Star a document" }));
        const picker = within(screen.getByRole("group", { name: "Star a document" }));
        expect(picker.getByRole("checkbox", { name: "Document 9" })).toBeDisabled();
        expect(picker.getByRole("checkbox", { name: "Document 1" })).toBeEnabled();
        fireEvent.click(picker.getByRole("checkbox", { name: "Document 1" }));
        expect(picker.getByRole("checkbox", { name: "Document 9" })).toBeEnabled();
    });
});

function chooseScope(value = "company-architecture:101") {
    fireEvent.click(screen.getByRole("button", { name: "Limit a document to certain passages" }));
    fireEvent.change(screen.getByLabelText("Source to inspect"), { target: { value } });
}
function inspect(purpose: "company-architecture" | "personal-star" = "company-architecture") {
    return {
        document: { id: purpose === "personal-star" ? "303" : "101", title: "Source" },
        purpose,
        configurationVersion: purpose === "personal-star" ? version : 2,
        pin: { status: "missing_version" as const, scope: pin },
        versions: [{ version: "22", createdAt: "2026-11-01T00:00:00Z" }],
        preview: null,
    };
}

describe("limiting a document to certain passages", () => {
    it("clears one company pin through policy CAS while preserving the other scope", async () => {
        jest.spyOn(weeklyReviewApi, "read").mockResolvedValue(inspect());
        await renderContext();
        chooseScope();
        fireEvent.click(await screen.findByRole("button", { name: "Clear pinned scope" }));
        await waitFor(() =>
            expect(weeklyReviewApi.savePolicy).toHaveBeenCalledWith({
                expectedVersion: 2,
                architectureDocumentId: "101",
                requiredDocumentIds: ["202"],
                requiredSourceScopes: { "202": pin },
            })
        );
    });

    it("clears a personal pin through preference CAS and preserves other stars and scopes", async () => {
        context = {
            ...context,
            preferences: {
                ...context.preferences!,
                star_document_ids: ["303", "404"],
                star_source_scopes: { "303": pin, "404": pin },
            },
        };
        jest.spyOn(weeklyReviewApi, "read").mockResolvedValue(inspect("personal-star"));
        await renderContext();
        chooseScope("personal-star:303");
        fireEvent.click(await screen.findByRole("button", { name: "Clear pinned scope" }));
        await waitFor(() =>
            expect(weeklyReviewApi.saveStars).toHaveBeenCalledWith({
                expectedVersion: 3,
                starDocumentIds: ["303", "404"],
                starSourceScopes: { "404": pin },
            })
        );
    });

    it("leaves a failed scope clear actionable with its localized admission message", async () => {
        jest.spyOn(weeklyReviewApi, "read").mockResolvedValue(inspect());
        jest.spyOn(weeklyReviewApi, "savePolicy").mockRejectedValue(
            Error("source_context_unavailable")
        );
        await renderContext();
        chooseScope();
        fireEvent.click(await screen.findByRole("button", { name: "Clear pinned scope" }));
        await waitFor(() =>
            expect(
                screen
                    .getAllByRole("alert")
                    .some(alert =>
                        alert.textContent?.includes(
                            "The text for this document is not available yet. Check its source preview and try again."
                        )
                    )
            ).toBe(true)
        );
        expect(screen.getByRole("button", { name: "Clear pinned scope" })).toBeEnabled();
    });

    it("reapproves one personal pin through a normal save without dropping another scope", async () => {
        const hash = (text: string) => createHash("sha256").update(text).digest("hex");
        const text = "alpha beta";
        context = {
            ...context,
            preferences: {
                ...context.preferences!,
                star_document_ids: ["303", "404"],
                star_source_scopes: { "303": pin, "404": pin },
            },
        };
        jest.spyOn(weeklyReviewApi, "read").mockImplementation(
            async path =>
                ({
                    ...inspect("personal-star"),
                    preview: path.includes("version=22")
                        ? {
                              version: "22",
                              parentHash: hash(text),
                              text,
                              chunks: [],
                              originalCompleteness: "unknown",
                              offsetEncoding: "utf16_half_open",
                          }
                        : null,
                }) as never
        );
        await renderContext();
        chooseScope("personal-star:303");
        await screen.findByLabelText("Source version");
        fireEvent.change(screen.getByLabelText("Source version"), { target: { value: "22" } });
        await screen.findByLabelText("Scope qualification");
        for (const [label, value] of [
            ["Scope qualification", "Pricing spans reviewed"],
            ["Unit ID 1", "pricing"],
            ["Start offset 1", "0"],
            ["End offset 1", "5"],
        ])
            fireEvent.change(screen.getByLabelText(label!), { target: { value } });
        fireEvent.click(screen.getByRole("button", { name: "Approve finite scope" }));
        await waitFor(() =>
            expect(weeklyReviewApi.saveStars).toHaveBeenCalledWith({
                expectedVersion: 3,
                starDocumentIds: ["303", "404"],
                starSourceScopes: {
                    "303": {
                        version: "22",
                        expectedParentHash: hash(text),
                        qualification: "Pricing spans reviewed",
                        requiredUnits: [
                            { id: "pricing", start: 0, end: 5, excerptHash: hash("alpha") },
                        ],
                    },
                    "404": pin,
                },
            })
        );
        // Saved: the editor inspects again at the new version instead of calling it stale.
        await waitFor(() =>
            expect(screen.queryByText(/Source configuration changed/)).not.toBeInTheDocument()
        );
    });
});

describe("your role", () => {
    it("is hidden when retrieval is disabled, without inferring a role", async () => {
        roleContext = { ...roleContext, enabled: false, role: null };
        await renderContext();
        expect(screen.queryByRole("heading", { name: "Your role" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Set your role" })).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Primary business role")).not.toBeInTheDocument();
    });

    it("sets a role from nothing and shows it once saved", async () => {
        roleContext = { ...roleContext, role: null };
        jest.spyOn(weeklyReviewApi, "saveRole").mockImplementation(async input => {
            version++;
            if ("primaryRole" in input)
                roleContext = {
                    ...roleContext,
                    role: {
                        ...(roleContext.role ?? {
                            schemaVersion: "vantage-business-role/v1",
                            confirmedBy: "person",
                            companyId: "1",
                            revision: 1,
                            confirmed: true,
                        }),
                        primaryRole: input.primaryRole,
                        responsibilities: input.responsibilities,
                        priorities: input.priorities,
                    } as NonNullable<WeeklyReviewRoleDto["role"]>,
                };
            return { role: roleContext.role, version };
        });
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name: "Set your role" }));
        fireEvent.change(screen.getByLabelText("Primary business role"), {
            target: { value: "Founder" },
        });
        fireEvent.click(screen.getByRole("checkbox", { name: confirmName }));
        fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
        await waitFor(() =>
            expect(weeklyReviewApi.saveRole).toHaveBeenCalledWith({
                primaryRole: "Founder",
                responsibilities: [],
                priorities: [],
                confirmed: true,
                expectedVersion: 3,
            })
        );
        expect(await within(region("Your role")).findByText("Founder")).toBeInTheDocument();
        expect(screen.queryByLabelText("Primary business role")).not.toBeInTheDocument();
        expect(toast.success).toHaveBeenCalledWith("Your role saved");
    });

    it("clears the role only after asking", async () => {
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name: "Clear your role" }));
        expect(weeklyReviewApi.saveRole).not.toHaveBeenCalled();
        fireEvent.click(screen.getByTestId("confirm-accept"));
        await waitFor(() =>
            expect(weeklyReviewApi.saveRole).toHaveBeenCalledWith({
                role: null,
                expectedVersion: 3,
            })
        );
    });
});

describe("goals and agents", () => {
    it.each([true, false])("show only when v2Enabled is %s", async v2Enabled => {
        context = { ...context, v2Enabled };
        await renderContext();
        if (v2Enabled) {
            expect(await screen.findByText("Find why teams stall.")).toBeInTheDocument();
            expect(screen.getByRole("heading", { name: "Agents" })).toBeInTheDocument();
            expect(region("Agents")).toHaveTextContent("2 available");
        } else {
            expect(screen.queryByRole("heading", { name: "Your goals" })).not.toBeInTheDocument();
            expect(screen.queryByRole("heading", { name: "Agents" })).not.toBeInTheDocument();
            expect(v2Api.settings).not.toHaveBeenCalled();
        }
        expect(weeklyReviewApi.list).not.toHaveBeenCalled();
    });

    it("edits the goals one per line and keeps the chosen agents", async () => {
        context = { ...context, v2Enabled: true };
        await renderContext();
        fireEvent.click(await screen.findByRole("button", { name: "Edit your goals" }));
        const field = screen.getByLabelText("One goal per line");
        expect(field).toHaveValue("Find why teams stall.\nLand Acme.");
        fireEvent.change(field, {
            target: { value: " Find why teams stall. \n\nReport one signup number.\n" },
        });
        expect(field).toHaveValue(" Find why teams stall. \n\nReport one signup number.\n");
        fireEvent.click(screen.getByRole("button", { name: "Save goals" }));
        await waitFor(() =>
            expect(v2Api.saveSettings).toHaveBeenCalledWith({
                goals: ["Find why teams stall.", "Report one signup number."],
                personaIds: ["analyst"],
            })
        );
        expect(await screen.findByText("Report one signup number.")).toBeInTheDocument();
        expect(screen.queryByLabelText("One goal per line")).not.toBeInTheDocument();
        expect(toast.success).toHaveBeenCalledWith("Goals saved");
    });

    it("keeps the goals editor open when the save fails", async () => {
        context = { ...context, v2Enabled: true };
        jest.mocked(v2Api.saveSettings).mockRejectedValue(Error("v2_temporarily_unavailable"));
        await renderContext();
        fireEvent.click(await screen.findByRole("button", { name: "Edit your goals" }));
        fireEvent.change(screen.getByLabelText("One goal per line"), {
            target: { value: "Draft goal" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Save goals" }));
        expect(await screen.findByRole("alert")).toHaveTextContent(
            "Could not save settings. Try again."
        );
        expect(screen.getByLabelText("One goal per line")).toHaveValue("Draft goal");
        expect(toast.success).not.toHaveBeenCalled();
    });

    it("offers goals to add when there are none", async () => {
        context = { ...context, v2Enabled: true };
        settings = { ...settings, goals: [] };
        await renderContext();
        expect(await screen.findByText("No goals yet.")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Edit your goals" })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Add goals" }));
        expect(screen.getByLabelText("One goal per line")).toHaveValue("");
    });

    it("lets an agent take tasks with its switch, saving the goals unchanged", async () => {
        context = { ...context, v2Enabled: true };
        await renderContext();
        const on = await screen.findByRole("switch", {
            name: "Analyst can take tasks in your plans",
        });
        const off = screen.getByRole("switch", { name: "Writer can take tasks in your plans" });
        expect(on).toBeChecked();
        expect(off).not.toBeChecked();
        await waitFor(() =>
            expect(fetchMock).toHaveBeenCalledWith(
                "/api/vantage/planning/agents/analyst/heartbeat",
                expect.anything()
            )
        );
        expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/agents/writer/"))).toBe(
            false
        );
        expect(
            within(region("Analyst")).getByRole("button", { name: "Wake the agent" })
        ).toBeEnabled();
        expect(
            within(region("Writer")).queryByRole("button", { name: "Wake the agent" })
        ).not.toBeInTheDocument();
        fireEvent.click(off);
        await waitFor(() =>
            expect(v2Api.saveSettings).toHaveBeenCalledWith({
                goals: ["Find why teams stall.", "Land Acme."],
                personaIds: ["analyst", "writer"],
            })
        );
        expect(
            await within(region("Writer")).findByRole("button", { name: "Wake the agent" })
        ).toBeInTheDocument();
    });

    it("puts a switch back when its save fails", async () => {
        context = { ...context, v2Enabled: true };
        jest.mocked(v2Api.saveSettings).mockRejectedValue(Error("v2_temporarily_unavailable"));
        await renderContext();
        fireEvent.click(
            await screen.findByRole("switch", { name: "Writer can take tasks in your plans" })
        );
        expect(await screen.findByRole("alert")).toHaveTextContent(
            "Could not save settings. Try again."
        );
        expect(
            screen.getByRole("switch", { name: "Writer can take tasks in your plans" })
        ).not.toBeChecked();
    });

    it("says when no agent is available", async () => {
        context = { ...context, v2Enabled: true };
        settings = { ...settings, personaIds: [], personas: [] };
        await renderContext();
        expect(
            await screen.findByText(
                "No active agents are available. You can assign work to yourself."
            )
        ).toBeInTheDocument();
        expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    });

    it("says when settings could not load and tries again", async () => {
        context = { ...context, v2Enabled: true };
        jest.mocked(v2Api.settings).mockRejectedValueOnce(Error("v2_unavailable"));
        await renderContext();
        expect(
            await screen.findByText("Could not load settings. Refresh and try again.")
        ).toBeInTheDocument();
        expect(screen.queryByRole("heading", { name: "Agents" })).not.toBeInTheDocument();
        fireEvent.click(within(region("Your goals")).getByRole("button", { name: "Try again" }));
        expect(await screen.findByText("Find why teams stall.")).toBeInTheDocument();
        expect(v2Api.settings).toHaveBeenCalledTimes(2);
    });

    it("says goals and agents in Chinese and confirms the save there", async () => {
        context = { ...context, v2Enabled: true };
        renderWithLocale(<ContextScreen week="2026-11-12" />, "zh-CN");
        fireEvent.click(await screen.findByRole("button", { name: "编辑你的目标" }));
        fireEvent.change(screen.getByRole("textbox"), {
            target: { value: "找到团队停滞的原因。" },
        });
        fireEvent.click(screen.getByRole("button", { name: "保存目标" }));
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("目标已保存"));
        expect(
            screen.getByRole("switch", { name: "Analyst 可以接手你计划中的任务" })
        ).toBeChecked();
    });

    it("follows the current editing permission for goals and agents", async () => {
        context = { ...context, v2Enabled: true, canConfigure: false };
        roleContext = { ...roleContext, canEdit: false };
        await renderContext();
        expect(await screen.findByText("Find why teams stall.")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Edit your goals" })).not.toBeInTheDocument();
        for (const name of [
            "Analyst can take tasks in your plans",
            "Writer can take tasks in your plans",
        ])
            expect(screen.getByRole("switch", { name })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Wake the agent" })).toBeDisabled();
    });
});

describe("topics you follow", () => {
    it("lists each topic's first question, the documents it watches and who", async () => {
        topics = [
            topic(),
            topic({
                id: pricingId,
                title: "Pricing-page default",
                status: "closed",
                openQuestions: ["Which plan should the page open on?"],
                people: [],
                watches: [],
            }),
        ];
        await renderContext();
        const list = region("Topics you follow");
        expect(within(list).getByText("Activation")).toBeInTheDocument();
        expect(
            within(list).getByText("Why do teams stall before their first invoice?")
        ).toBeInTheDocument();
        expect(list).toHaveTextContent("2 documents");
        expect(list).toHaveTextContent("Maya");
        expect(within(list).getByText("Closed")).toBeInTheDocument();
        expect(
            within(list).queryByText("Which plan should the page open on?")
        ).not.toBeInTheDocument();
        expect(
            within(list).getByRole("button", { name: "Reopen Pricing-page default" })
        ).toBeEnabled();
        expect(within(list).getByRole("button", { name: "Close Activation" })).toBeEnabled();
    });

    it("creates a topic, one item per line, keeping line breaks while typing", async () => {
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name: "New topic" }));
        const form = within(screen.getByRole("group", { name: "New topic" }));
        fireEvent.change(form.getByLabelText("Topic"), { target: { value: " Churn " } });
        const questions = form.getByLabelText("Open questions");
        fireEvent.change(questions, { target: { value: "Why do teams leave?\n" } });
        expect(questions).toHaveValue("Why do teams leave?\n");
        fireEvent.change(questions, {
            target: { value: "Why do teams leave?\n\n Who leaves first? " },
        });
        fireEvent.change(form.getByLabelText("People"), { target: { value: "Maya" } });
        fireEvent.click(form.getByRole("checkbox", { name: "Roadmap" }));
        fireEvent.click(form.getByRole("button", { name: "Save topic" }));
        await waitFor(() =>
            expect(topicWrite).toHaveBeenCalledWith("POST", {
                title: "Churn",
                status: "active",
                openQuestions: ["Why do teams leave?", "Who leaves first?"],
                decisionChangers: [],
                keywords: [],
                people: ["Maya"],
                metrics: [],
                watches: ["404"],
            })
        );
        await waitFor(() =>
            expect(screen.queryByRole("group", { name: "New topic" })).not.toBeInTheDocument()
        );
    });

    it("edits a topic against the revision it was opened at", async () => {
        topics = [topic({ revision: 4 })];
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name: "Edit Activation" }));
        const form = within(screen.getByRole("group", { name: "Edit topic" }));
        expect(form.getByLabelText("Topic")).toHaveValue("Activation");
        expect(form.getByRole("checkbox", { name: "Customer findings" })).toBeChecked();
        fireEvent.change(form.getByLabelText("Topic"), { target: { value: "Activation stalls" } });
        fireEvent.click(form.getByRole("button", { name: "Save topic" }));
        await waitFor(() =>
            expect(topicWrite).toHaveBeenCalledWith("PATCH", {
                id: activationId,
                expectedRevision: 4,
                title: "Activation stalls",
                status: "active",
                openQuestions: ["Why do teams stall before their first invoice?"],
                decisionChangers: [],
                keywords: [],
                people: ["Maya"],
                metrics: [],
                watches: ["202", "404"],
            })
        );
    });

    it("closes and reopens a topic", async () => {
        topics = [
            topic(),
            topic({ id: pricingId, title: "Pricing", status: "closed", revision: 2 }),
        ];
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name: "Close Activation" }));
        await waitFor(() =>
            expect(topicWrite).toHaveBeenCalledWith(
                "PATCH",
                expect.objectContaining({ id: activationId, status: "closed", expectedRevision: 1 })
            )
        );
        expect(topicWrite.mock.calls[0]![1]).not.toHaveProperty("revision");
        await waitFor(() =>
            expect(screen.getByRole("button", { name: "Reopen Pricing" })).toBeEnabled()
        );
        fireEvent.click(screen.getByRole("button", { name: "Reopen Pricing" }));
        await waitFor(() =>
            expect(topicWrite).toHaveBeenLastCalledWith(
                "PATCH",
                expect.objectContaining({ id: pricingId, status: "active", expectedRevision: 2 })
            )
        );
    });

    it("keeps your words when a topic changed elsewhere, and still refuses the old revision", async () => {
        topics = [topic()];
        topicWrite.mockReturnValue({ status: 409, body: { error: "stale_personal_topic" } });
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name: "Edit Activation" }));
        const form = within(screen.getByRole("group", { name: "Edit topic" }));
        fireEvent.change(form.getByLabelText("Topic"), { target: { value: "Mine" } });
        topics = [topic({ title: "Theirs", revision: 2 })];
        fireEvent.click(form.getByRole("button", { name: "Save topic" }));
        expect(await form.findByRole("alert")).toHaveTextContent(
            "This topic changed somewhere else. Cancel, then edit it again to start from the latest version."
        );
        expect(form.getByLabelText("Topic")).toHaveValue("Mine");
        await waitFor(() => expect(topicReads()).toBe(2));
        await waitFor(() => expect(form.getByRole("button", { name: "Save topic" })).toBeEnabled());
        fireEvent.click(form.getByRole("button", { name: "Save topic" }));
        await waitFor(() => expect(topicWrite).toHaveBeenCalledTimes(2));
        expect(topicWrite.mock.calls[1]![1]).toEqual(
            expect.objectContaining({ expectedRevision: 1 })
        );
        // Cancel waits for the save on its way, then closes the form over the latest version.
        await waitFor(() => expect(form.getByRole("button", { name: "Cancel" })).toBeEnabled());
        fireEvent.click(form.getByRole("button", { name: "Cancel" }));
        expect(screen.getByText("Theirs")).toBeInTheDocument();
    });

    it("keeps Cancel waiting while a topic saves, so a failed save keeps your words", async () => {
        const gate = deferred<void>();
        const answer = fetchMock.getMockImplementation()!;
        fetchMock.mockImplementation((input: string, init?: RequestInit) =>
            init?.method === "POST"
                ? gate.promise.then(() => answer(input, init))
                : answer(input, init)
        );
        topicWrite.mockReturnValue({ status: 503, body: { error: "review_unavailable" } });
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name: "New topic" }));
        const form = within(screen.getByRole("group", { name: "New topic" }));
        fireEvent.change(form.getByLabelText("Topic"), { target: { value: "Churn" } });
        fireEvent.click(form.getByRole("button", { name: "Save topic" }));
        await waitFor(() => expect(form.getByRole("button", { name: "Cancel" })).toBeDisabled());
        gate.resolve();
        expect(await form.findByRole("alert")).toHaveTextContent(
            "Could not save the topic. Try again."
        );
        expect(form.getByRole("button", { name: "Cancel" })).toBeEnabled();
        expect(form.getByLabelText("Topic")).toHaveValue("Churn");
    });

    it.each([
        ["Close Activation", "Could not close this topic. Try again."],
        ["Reopen Pricing", "Could not reopen this topic. Try again."],
    ])("says on the topic itself when %s did not go through", async (name, message) => {
        topics = [
            topic(),
            topic({ id: pricingId, title: "Pricing", status: "closed", revision: 2 }),
        ];
        topicWrite.mockReturnValue({ status: 503, body: { error: "review_unavailable" } });
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name }));
        const alert = await within(region("Topics you follow")).findByRole("alert");
        expect(alert).toHaveTextContent(message);
        // On the row that was acted on, not at the top of the list or in a form.
        expect(alert.closest("li")).toBe(screen.getByRole("button", { name }).closest("li"));
        expect(within(region("Topics you follow")).getAllByRole("alert")).toHaveLength(1);
        await waitFor(() => expect(screen.getByRole("button", { name })).toBeEnabled());
        expect(topicReads()).toBe(1);
    });

    it("says on the topic when Close met a newer version, and shows that version", async () => {
        topics = [topic(), topic({ id: pricingId, title: "Pricing", revision: 2 })];
        topicWrite.mockReturnValue({ status: 409, body: { error: "stale_personal_topic" } });
        await renderContext();
        topics = [
            topic({ title: "Activation, renamed", revision: 2 }),
            topic({ id: pricingId, title: "Pricing", revision: 2 }),
        ];
        fireEvent.click(screen.getByRole("button", { name: "Close Activation" }));
        const row = (await screen.findByText("Activation, renamed")).closest("li")!;
        expect(within(row).getByRole("alert")).toHaveTextContent(
            "This topic changed somewhere else, so it wasn’t closed. Its latest version is shown."
        );
        expect(within(row).getByRole("alert")).not.toHaveTextContent("Cancel, then edit it again");
        expect(within(region("Topics you follow")).getAllByRole("alert")).toHaveLength(1);
        expect(topicReads()).toBe(2);
        await waitFor(() =>
            expect(
                within(row).getByRole("button", { name: "Close Activation, renamed" })
            ).toBeEnabled()
        );
    });

    it("keeps a draft open on one topic while another is closed", async () => {
        topics = [topic(), topic({ id: pricingId, title: "Pricing", revision: 2 })];
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name: "Edit Pricing" }));
        fireEvent.change(
            within(screen.getByRole("group", { name: "Edit topic" })).getByLabelText("Topic"),
            { target: { value: "Pricing, half written" } }
        );
        fireEvent.click(screen.getByRole("button", { name: "Close Activation" }));
        await waitFor(() =>
            expect(topicWrite).toHaveBeenCalledWith(
                "PATCH",
                expect.objectContaining({ id: activationId, status: "closed" })
            )
        );
        await waitFor(() => expect(topicReads()).toBe(2));
        const form = within(screen.getByRole("group", { name: "Edit topic" }));
        await waitFor(() => expect(form.getByRole("button", { name: "Save topic" })).toBeEnabled());
        expect(form.getByLabelText("Topic")).toHaveValue("Pricing, half written");
    });

    it("says when a topic could not be saved", async () => {
        topicWrite.mockReturnValue({ status: 503, body: { error: "review_unavailable" } });
        await renderContext();
        fireEvent.click(screen.getByRole("button", { name: "New topic" }));
        const form = within(screen.getByRole("group", { name: "New topic" }));
        fireEvent.change(form.getByLabelText("Topic"), { target: { value: "Churn" } });
        fireEvent.click(form.getByRole("button", { name: "Save topic" }));
        expect(await form.findByRole("alert")).toHaveTextContent(
            "Could not save the topic. Try again."
        );
        expect(form.getByLabelText("Topic")).toHaveValue("Churn");
    });

    it("says when topics could not load and tries again", async () => {
        topicsFail = true;
        await renderContext();
        expect(screen.getByText("Could not load your topics.")).toBeInTheDocument();
        topicsFail = false;
        topics = [topic()];
        fireEvent.click(
            within(region("Topics you follow")).getByRole("button", { name: "Try again" })
        );
        expect(await screen.findByText("Activation")).toBeInTheDocument();
    });
});
