/** @jest-environment jsdom */
import React from "react";
import { screen } from "@testing-library/react";
import { useWeeklyReviewFailureText } from "~/app/employer/tools/vantage/_lib/weekly-review-errors";
import type { WeeklyReviewFailureSummary } from "~/app/employer/tools/vantage/api";
import { renderWithLocale } from "~/i18n/testing/render";

function Guidance({ failure }: { failure: WeeklyReviewFailureSummary }) {
    return <div role="alert">{useWeeklyReviewFailureText()(failure)}</div>;
}

it.each([
    [
        "en",
        "The report ran out of time while writing a draft.",
        "1 generation attempt, 1 revision, 0 Judge retries",
    ],
    [
        "zh-CN",
        "\u64b0\u5199\u5468\u62a5\u8349\u7a3f\u65f6\u8d85\u65f6\u3002",
        "1 \u6b21\u751f\u6210\u30011 \u6b21\u4fee\u8ba2\u30010 \u6b21\u8bc4\u5ba1\u91cd\u8bd5",
    ],
] as const)(
    "shows the active stage and dispatched recovery counts in %s",
    (locale, timeout, recovery) => {
        renderWithLocale(
            <Guidance
                failure={{
                    stage: "generation",
                    code: "review_deadline_exceeded",
                    statusClass: "timeout",
                    judgeCodes: ["judge_critical_expectation_missed"],
                    validatorCodes: [],
                    recovery: {
                        timedOut: true,
                        steps: [
                            { generation: 1, revision: 0, stage: "generation", codes: [] },
                            {
                                generation: 1,
                                revision: 0,
                                stage: "judge",
                                judgeAttempt: 1,
                                codes: ["judge_critical_expectation_missed"],
                            },
                            { generation: 1, revision: 1, stage: "generation", codes: [] },
                        ],
                    },
                }}
            />,
            locale
        );
        const guidance = screen.getByRole("alert").textContent;
        expect(guidance).toContain(timeout);
        expect(guidance).toContain(recovery);
    }
);
