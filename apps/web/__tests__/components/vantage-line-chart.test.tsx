/** @jest-environment jsdom */

/**
 * A metric card's line chart labels its gridlines compactly ("$10.5K"), and
 * in full when compact labels would repeat — "$1.1万" for both 10,500 and
 * 11,000 in Chinese with one decimal, or "100K" for every line of a flat
 * metric.
 */
import React from "react";
import { render } from "@testing-library/react";
import "@testing-library/jest-dom";

import { LineChart } from "~/app/employer/tools/vantage/_components/metrics/LineChart";

const full = (value: number) => `$${value.toLocaleString("en-US")}`;
const compact = new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumSignificantDigits: 3,
});
const short = (value: number) => `$${compact.format(value)}`;

function gridlines(container: HTMLElement) {
    return [...container.querySelectorAll('text[text-anchor="end"]')].map(t => t.textContent);
}

function chart(values: number[]) {
    return render(
        <LineChart
            weekLabels={["Nov 9", "Nov 16", "Nov 23", "Nov 30"]}
            values={values}
            format={full}
            axisFormat={short}
            maxWeeks={8}
            label="MRR by week"
        />
    ).container;
}

describe("LineChart gridlines", () => {
    it("labels gridlines compactly", () => {
        expect(gridlines(chart([9800, 10150, 10900, 11240]))).toEqual([
            "$9.5K",
            "$10K",
            "$10.5K",
            "$11K",
            "$11.5K",
        ]);
    });

    it("writes every gridline in full when compact labels would repeat", () => {
        const labels = gridlines(chart([100000, 100150, 100300, 100400]));
        expect(labels.length).toBeGreaterThan(2);
        expect(new Set(labels).size).toBe(labels.length);
        for (const label of labels) expect(label).toMatch(/^\$100,\d00$/);
    });
});
