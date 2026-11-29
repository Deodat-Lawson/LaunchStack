import {
    DEFAULT_VANTAGE_GENERATION_EFFORT,
    generationReasoningControlFor,
} from "~/server/vantage/weekly-review-generation-effort";

jest.mock("~/lib/models", () => ({ resolveConfiguredChatRoute: jest.fn() }));

const effortRoute = {
    mode: "effort" as const,
    default: "none",
    levels: {
        none: { reasoning_effort: "none" },
        low: { reasoning_effort: "low" },
        medium: { reasoning_effort: "medium" },
    },
};

it.each(["none", "low", "medium"])("requests only the configured %s effort", effort => {
    expect(generationReasoningControlFor(effortRoute, effort)).toEqual({ enabled: true, effort });
});

it.each([undefined, "", "  "])("uses the measured default for a blank override %s", value => {
    expect(generationReasoningControlFor(effortRoute, value)).toEqual({
        enabled: true,
        effort: DEFAULT_VANTAGE_GENERATION_EFFORT,
    });
});

it("keeps preset behavior on an unbundled route when there is no explicit request", () => {
    expect(generationReasoningControlFor({ mode: "none" }, undefined)).toBeUndefined();
    expect(generationReasoningControlFor({ mode: "always" }, undefined)).toBeUndefined();
});

it("fails closed on invalid or unsupported overrides", () => {
    expect(() => generationReasoningControlFor(effortRoute, "high")).toThrow(
        "review_model_unavailable"
    );
    expect(() => generationReasoningControlFor({ mode: "always" }, "low")).toThrow(
        "review_model_unavailable"
    );
    expect(() =>
        generationReasoningControlFor(
            { ...effortRoute, levels: { none: { reasoning_effort: "none" } } },
            "medium"
        )
    ).toThrow("review_model_unavailable");
});
