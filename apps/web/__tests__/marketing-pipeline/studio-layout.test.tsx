/** @jest-environment jsdom */

/**
 * The post writer's layout: a finished run opens on its draft, and the rest
 * of what the run produced sits behind tabs instead of below it — claims
 * (with how many need a person), the reasoning, research and the run's own
 * steps. Past campaigns are a drawer behind a History button, not a column.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
// CSS modules are not mapped in this Jest config: class names are their keys.
jest.mock(
    "~/styles/Employer/MarketingPipeline.module.css",
    () => new Proxy({}, { get: (_target, key) => (key === "__esModule" ? false : String(key)) })
);

import { MarketingPipelineWorkspace } from "~/app/employer/documents/components/marketing-pipeline/MarketingPipelineWorkspace";
import {
    MARKETING_ACTIVE_SESSION_KEY,
    MARKETING_SESSIONS_STORAGE_KEY,
} from "~/app/employer/documents/components/marketing-pipeline/shared";

const MESSAGE = "Onboarding takes 40% less time than before.";

function seed(platform = "linkedin") {
    const session = {
        id: "s1",
        createdAt: 1,
        updatedAt: 1,
        platform,
        prompt: "Announce faster onboarding",
        viewMode: "preview",
        editableMessage: MESSAGE,
        messageVariants: [
            { id: "v1", label: "Best", text: MESSAGE, createdAt: 1 },
            {
                id: "v2",
                label: "Another angle",
                text: "A second approach to onboarding.",
                createdAt: 2,
            },
        ],
        activeVariantId: "v1",
        result: {
            platform,
            message: MESSAGE,
            "image/video": "image",
            normalizedInput: { platform, prompt: "Announce faster onboarding" },
            research: [
                { title: "Benchmark A", url: "https://a.example", snippet: "…", source: "web" },
                { title: "Benchmark B", url: "https://b.example", snippet: "…", source: "web" },
            ],
            claimSources: [
                {
                    claim: "Onboarding takes 40% less time",
                    support: "supported",
                    match: { sourceDoc: "Handbook", excerpt: "40% faster", relevance: 0.9 },
                },
                {
                    claim: "A human on every first call",
                    support: "unsupported",
                    match: null,
                },
                {
                    claim: "Built for small operations teams",
                    support: "supported",
                    reason: "The description says it is built for small operations teams.",
                    match: {
                        source: "company-profile",
                        sourceDoc: "Company profile",
                        excerpt: "It is built for small operations teams.",
                        relevance: null,
                    },
                },
            ],
        },
    };
    sessionStorage.setItem(MARKETING_SESSIONS_STORAGE_KEY, JSON.stringify([session]));
    sessionStorage.setItem(MARKETING_ACTIVE_SESSION_KEY, "s1");
}

beforeEach(() => {
    sessionStorage.clear();
    global.fetch = jest.fn(() =>
        Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { runs: [] } }),
        } as unknown as Response)
    ) as unknown as typeof fetch;
});

it("opens a finished run on its draft, with everything else one tab away", async () => {
    seed();
    render(<MarketingPipelineWorkspace embedded />);
    const tabs = await screen.findByRole("tablist");
    const names = within(tabs)
        .getAllByRole("tab")
        .map(t => t.textContent);
    expect(names).toEqual(["Draft", "Claims1", "Why it works", "Research2", "Process"]);
    expect(within(tabs).getByRole("tab", { name: /Draft/ })).toHaveAttribute(
        "aria-selected",
        "true"
    );
    // The draft is on screen; the claims are not, until asked for.
    expect(screen.getAllByText(MESSAGE).length).toBeGreaterThan(0);
    expect(screen.queryByText("A human on every first call")).not.toBeInTheDocument();

    // Radix tabs switch on mousedown (and keyboard), not click.
    fireEvent.mouseDown(within(tabs).getByRole("tab", { name: /Claims/ }));
    await waitFor(() =>
        expect(screen.getByText("A human on every first call")).toBeInTheDocument()
    );
    expect(screen.getByText("Not stated in your documents or company profile")).toBeInTheDocument();
    // A stored claim with no `source` (older runs) names its document.
    expect(screen.getByText("Stated in Handbook")).toBeInTheDocument();
});

it("names the company profile as the source of a claim it states", async () => {
    seed();
    render(<MarketingPipelineWorkspace embedded />);
    const tabs = await screen.findByRole("tablist");
    // Two of three supported; the profile-backed claim is not one "to review".
    expect(within(tabs).getByRole("tab", { name: /Claims/ }).textContent).toBe("Claims1");
    fireEvent.mouseDown(within(tabs).getByRole("tab", { name: /Claims/ }));
    const claim = await screen.findByText("Built for small operations teams");
    const row = claim.parentElement!;
    expect(within(row).getByText("Stated in your company profile")).toBeInTheDocument();
    expect(within(row).getByText(/It is built for small operations teams\./)).toBeInTheDocument();
    expect(
        screen.getByText(
            "Claims checked against your documents and company profile (2/3 supported)"
        )
    ).toBeInTheDocument();
});

it("keeps past campaigns in a drawer behind History, not a column", async () => {
    seed();
    render(<MarketingPipelineWorkspace embedded />);
    const history = await screen.findByRole("button", { name: "History (1)" });
    // No session list on the page itself…
    expect(
        screen.queryByRole("button", { name: /Announce faster onboarding/ })
    ).not.toBeInTheDocument();
    act(() => {
        fireEvent.click(history);
    });
    const drawer = await screen.findByRole("dialog");
    // …it is in the drawer.
    expect(
        within(drawer).getByRole("button", { name: /Announce faster onboarding/ })
    ).toBeInTheDocument();
});

it("shows where the draft will appear before any run", async () => {
    render(<MarketingPipelineWorkspace embedded />);
    // Pick a platform first: the workspace opens on the platform picker.
    fireEvent.click(await screen.findByRole("button", { name: /LinkedIn/ }));
    expect(
        await screen.findByText("Your draft appears here. Describe what to promote and generate.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
});

it("labels the brief and keeps version switching beside the preview", async () => {
    seed();
    render(<MarketingPipelineWorkspace embedded />);
    expect(await screen.findByRole("textbox", { name: "Campaign brief" })).toBeVisible();
    const alternative = screen.getByRole("button", { name: "Another angle" });
    fireEvent.click(alternative);
    expect(alternative).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("A second approach to onboarding.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("textbox", { name: "Post text" })).toHaveValue(
        "A second approach to onboarding."
    );
});

it("opens the claims tab from the review notice", async () => {
    seed();
    render(<MarketingPipelineWorkspace embedded />);
    fireEvent.click(await screen.findByRole("button", { name: "1 claim needs your review" }));
    expect(screen.getByRole("tab", { name: /Claims/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("A human on every first call")).toBeInTheDocument();
});

describe("a network Brand posts to, and one it does not", () => {
    it("LinkedIn's draft can be copied, scheduled or published", async () => {
        seed("linkedin");
        render(<MarketingPipelineWorkspace embedded onSchedule={jest.fn()} />);
        expect(await screen.findByRole("button", { name: "Copy to LinkedIn" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "Schedule…" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Publish to LinkedIn" })).toBeInTheDocument();
        expect(screen.queryByText(/Brand doesn't post to/)).not.toBeInTheDocument();
    });

    it.each([
        ["tiktok", "TikTok"],
        ["hackernews", "Hacker News"],
        ["instagram", "Instagram"],
    ])("%s's draft is copy-only: no Publish, no Schedule, and it says so", async (id, label) => {
        seed(id);
        const onSchedule = jest.fn();
        render(<MarketingPipelineWorkspace embedded onSchedule={onSchedule} />);
        expect(await screen.findByRole("button", { name: `Copy to ${label}` })).toBeEnabled();
        expect(screen.getByText(`${label} preview`)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /Publish/ })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /Schedule/ })).not.toBeInTheDocument();
        expect(
            screen.getByText(
                `Brand doesn't post to ${label}. Copy the draft and post it there yourself.`
            )
        ).toBeInTheDocument();
        // Everything else a draft offers is still there.
        expect(screen.getByRole("button", { name: "Refine with AI" })).toBeEnabled();
        expect(global.fetch).not.toHaveBeenCalledWith(
            "/api/marketing-pipeline/publish",
            expect.anything()
        );
    });

    it("the picker offers all thirteen, each with its own card", async () => {
        render(<MarketingPipelineWorkspace embedded />);
        const names = [
            "Reddit",
            "Twitter / X",
            "LinkedIn",
            "Bluesky",
            "Instagram",
            "Threads",
            "Facebook",
            "TikTok",
            "YouTube",
            "Mastodon",
            "Hacker News",
            "Product Hunt",
            "Discord",
        ];
        await screen.findByRole("button", { name: /LinkedIn/ });
        for (const name of names) {
            expect(screen.getByText(name, { selector: "span" })).toBeInTheDocument();
        }
        fireEvent.click(screen.getByRole("button", { name: /Product Hunt/ }));
        expect(
            await screen.findByPlaceholderText(
                "What are you launching, who is it for, and why did you build it?"
            )
        ).toBeInTheDocument();
        // A launch page takes no hashtags, so there is no hashtag field to fill.
        expect(screen.queryByText("Hashtags")).not.toBeInTheDocument();
    });
});
