/**
 * POST /api/prospects/segments/draft: a text read into draft segments by the
 * workspace's model. What it refuses (and in which words), that the model is
 * resolved and called inside the workspace's scope, that a model failure is
 * its own sentence rather than a 500 (and a provider out of credit is Chat's
 * sentence, not "try again"), and that the company profile's
 * description goes to the draft step as the last resort for "what you sell".
 */
import type * as Llm from "@launchstack/llm";
import { NextResponse, type NextRequest } from "next/server";

import type { SegmentDraft } from "~/app/employer/tools/growth/prospects/api";
import { AiAllowanceExceededError } from "~/server/ai-usage/errors";

let mockHasModel = true;
let mockInScope = false;
// Whose provider account the scope's endpoint is: the server's, or one a workspace brought.
let mockOwner: "deployment" | "workspace" = "deployment";
const mockScopes: unknown[] = [];
const mockResolve = jest.fn();
const mockDraft = jest.fn();
const mockProfile = jest.fn();
const mockRefuse = jest.fn();

jest.mock("~/lib/require-workspace-context", () => ({
    requireWorkspaceContext: jest.fn(async () => ({
        success: true,
        data: { companyId: 7n, authUserId: "user-1", userPk: 1 },
    })),
}));
jest.mock("~/server/ai-usage/refusal", () => ({
    refuseAtAiAllowance: (...args: unknown[]) => mockRefuse(...args),
    allowanceRefusalBody: () => ({ success: false, code: "ai_allowance_reached" }),
}));
jest.mock("~/server/workspace-models/scope", () => ({
    loadWorkspaceChatModelsScope: jest.fn(async () => ({ source: "deployment" })),
    // A real scope, so a provider failure is worded for whoever owns the endpoint.
    withWorkspaceChatModels: async (companyId: unknown, use: unknown, fn: () => unknown) => {
        mockScopes.push({ companyId, use });
        mockInScope = true;
        try {
            const endpoint = {
                baseUrl: "https://models.example.com/v1",
                apiKey: "test",
                owner: mockOwner,
            };
            return await jest
                .requireActual<typeof Llm>("@launchstack/llm")
                .runWithChatModelsScope({ source: mockOwner, config: { endpoint } as never }, fn);
        } finally {
            mockInScope = false;
        }
    },
}));
jest.mock("~/server/prospects/run-mode", () => ({
    readRunEnvironment: () => ({ hasModel: mockHasModel, hasSearch: false }),
}));
jest.mock("~/server/prospects/service", () => ({
    profileOffering: (...args: unknown[]) => mockProfile(...args),
    ProspectsError: class extends Error {},
    StageTransitionError: class extends Error {},
}));
jest.mock("~/lib/models", () => ({
    resolveConfiguredChatModel: (...args: unknown[]) => mockResolve(...args),
    describeChatResolutionFailure: (error: Error) => ({ status: 400, message: error.message }),
}));
jest.mock("@launchstack/pipelines/distribution/draft", () => ({
    SEGMENT_DRAFT_LIMITS: { inputChars: 20_000 },
    draftSegmentsWithUsage: (...args: unknown[]) => mockDraft(...args),
}));

import { POST } from "~/app/api/prospects/segments/draft/route";
import { clearRateLimitStore } from "~/lib/rate-limiter";

const DRAFT: SegmentDraft = {
    segments: [{ name: "Hotel groups", kinds: ["hotel groups"] }],
    offering: "Laundry scheduling software.",
    offeringSource: "profile",
    usedBy: null,
    notFit: null,
    places: [],
    notKept: [],
};

function post(body: unknown, locale?: string) {
    return POST(
        new Request("http://localhost/api/prospects/segments/draft", {
            method: "POST",
            headers: {
                "content-type": "application/json",
                ...(locale ? { cookie: `ls-locale=${locale}.1` } : {}),
            },
            body: JSON.stringify(body),
        }) as unknown as NextRequest
    );
}

beforeEach(() => {
    clearRateLimitStore();
    mockHasModel = true;
    mockOwner = "deployment";
    mockScopes.length = 0;
    mockRefuse.mockReset().mockResolvedValue(null);
    mockProfile.mockReset().mockResolvedValue("Laundry scheduling software.");
    mockResolve.mockReset().mockImplementation(() => {
        // The model must be resolved inside the workspace's scope, never before it.
        if (!mockInScope) throw new Error("resolved outside the workspace scope");
        return { modelId: "resolved-model" };
    });
    mockDraft.mockReset().mockResolvedValue({
        draft: DRAFT,
        usage: { inputTokens: 10, outputTokens: 5 },
        modelId: "m",
    });
});

describe("POST /api/prospects/segments/draft: what it refuses", () => {
    it("asks for the text when there is none", async () => {
        for (const body of [{}, { text: "   " }, { text: 42 }]) {
            const res = await post(body);
            expect(res.status).toBe(400);
            expect(await res.json()).toEqual({
                error: "Paste the text that says who buys from you.",
                field: "text",
            });
        }
        expect(mockDraft).not.toHaveBeenCalled();
    });

    it("says how long the text is and how long it may be", async () => {
        const res = await post({ text: "x".repeat(20_001) });
        expect(res.status).toBe(400);
        expect((await res.json()).error).toBe(
            "The text is 20,001 characters; it can be up to 20,000. Paste only the part that says who buys."
        );
        expect(mockDraft).not.toHaveBeenCalled();
    });

    it("says the context is too long, in the reader's language", async () => {
        const res = await post(
            { text: "Hotels buy from us.", context: "y".repeat(20_500) },
            "zh-CN"
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({
            error: "随文字一起发送的其他回答有 20,500 个字符，最多 20,000 个。请改为把文字粘贴到输入框中。",
            field: "context",
        });
    });

    it("says no model is set up, without calling one", async () => {
        mockHasModel = false;
        const res = await post({ text: "Hotels buy from us." });
        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({
            error: "No AI model is set up, so the text can't be read. Ask an admin to add one in Models & usage, or fill in the fields yourself.",
            code: "no_model",
        });
        expect(mockResolve).not.toHaveBeenCalled();
        expect(mockDraft).not.toHaveBeenCalled();
    });

    it("answers the allowance refusal before any work", async () => {
        mockRefuse.mockResolvedValue(
            NextResponse.json(
                { code: "ai_allowance_reached", error: "At your limit." },
                { status: 429 }
            )
        );
        const res = await post({ text: "Hotels buy from us." });
        expect(res.status).toBe(429);
        expect((await res.json()).code).toBe("ai_allowance_reached");
        expect(mockRefuse).toHaveBeenCalledWith(7n, "user-1", "en");
        expect(mockDraft).not.toHaveBeenCalled();
    });

    it("says the model couldn't read the text when the call throws, not a 500", async () => {
        mockDraft.mockRejectedValue(new Error("upstream 502 from the provider"));
        const spy = jest.spyOn(console, "error").mockImplementation(() => {});
        const res = await post({ text: "Hotels buy from us." });
        spy.mockRestore();
        expect(res.status).toBe(502);
        expect(await res.json()).toEqual({
            error: "The model couldn't read that text into segments. Try again, or fill in the fields yourself.",
            code: "model_failed",
        });
    });

    it("says the AI service is out of credit, in Chat's words, when the provider refuses for billing", async () => {
        // What OpenRouter answers when the account has no credit left.
        mockDraft.mockRejectedValue(
            Object.assign(new Error("402 Insufficient credits. Add more using the billing page."), {
                status: 402,
            })
        );
        const spy = jest.spyOn(console, "error").mockImplementation(() => {});
        const res = await post({ text: "Hotels buy from us." });
        spy.mockRestore();
        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({
            error: "The AI service has reached its usage limit and can't answer right now. An administrator needs to restore it.",
            code: "provider_unavailable",
            // Asking again can't help an account out of credit.
            retryable: false,
        });
    });

    it("sends a workspace on its own provider to its admins, in the reader's language", async () => {
        mockOwner = "workspace";
        mockDraft.mockRejectedValue(new Error("insufficient credits on this account"));
        const spy = jest.spyOn(console, "error").mockImplementation(() => {});
        const res = await post({ text: "Hotels buy from us." }, "zh-CN");
        spy.mockRestore();
        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({
            error: "你工作区的 AI 服务商账户额度或配额已用完。工作区管理员可以在“模型与用量 › API 密钥”中修复。",
            code: "provider_unavailable",
            retryable: false,
        });
    });

    it("says a busy provider can be asked again", async () => {
        mockDraft.mockRejectedValue(
            Object.assign(new Error("429 Rate limit exceeded"), { status: 429 })
        );
        const spy = jest.spyOn(console, "warn").mockImplementation(() => {});
        const res = await post({ text: "Hotels buy from us." });
        spy.mockRestore();
        expect(res.status).toBe(429);
        expect(await res.json()).toEqual({
            error: "The AI service is busy right now. Try again in a moment.",
            code: "provider_unavailable",
            retryable: true,
        });
    });

    it("keeps an AI allowance reached during the call as the allowance, not a busy provider", async () => {
        mockDraft.mockRejectedValue(
            new AiAllowanceExceededError({ binding: "workspace", resetsAt: "2027-01-01" } as never)
        );
        const res = await post({ text: "Hotels buy from us." });
        expect(res.status).toBe(429);
        expect(await res.json()).toEqual({ success: false, code: "ai_allowance_reached" });
    });

    it("counts each person's drafts and says when to try again", async () => {
        for (let i = 0; i < 20; i++) expect((await post({ text: "Hotels buy." })).status).toBe(200);
        const res = await post({ text: "Hotels buy." });
        expect(res.status).toBe(429);
        const body = await res.json();
        expect(body.code).toBe("rate_limited");
        expect(body.error).toMatch(
            /^That was a lot of requests in a short time\. Try again in \d+ minutes?\.$/
        );
        expect(res.headers.get("Retry-After")).toBeTruthy();
    });
});

describe("POST /api/prospects/segments/draft: the draft", () => {
    it("drafts on a model resolved inside the workspace's scope, counted as Prospects for the person", async () => {
        const res = await post({ text: "  Hotels buy from us.  ", context: " We sell ovens. " });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ draft: DRAFT });
        expect(mockScopes).toEqual([
            { companyId: 7n, use: { feature: "prospects", userId: "user-1" } },
        ]);
        expect(mockResolve).toHaveBeenCalledWith({ route: "default", temperature: 0 });
        expect(mockDraft).toHaveBeenCalledWith(
            {
                text: "Hotels buy from us.",
                context: "We sell ovens.",
                profileOffering: "Laundry scheduling software.",
            },
            { modelId: "resolved-model" }
        );
    });

    it("passes no profile when the company has none, and drafts anyway when it can't be read", async () => {
        mockProfile.mockResolvedValueOnce(null);
        await post({ text: "Hotels buy from us." });
        expect(mockDraft.mock.calls[0]![0]).toEqual({
            text: "Hotels buy from us.",
            context: null,
            profileOffering: null,
        });

        mockProfile.mockRejectedValueOnce(new Error("db down"));
        const spy = jest.spyOn(console, "warn").mockImplementation(() => {});
        const res = await post({ text: "Hotels buy from us." });
        spy.mockRestore();
        expect(res.status).toBe(200);
        expect(mockDraft.mock.calls[1]![0].profileOffering).toBeNull();
    });
});
