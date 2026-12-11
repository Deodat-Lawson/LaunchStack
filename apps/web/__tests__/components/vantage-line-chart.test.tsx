/** @jest-environment jsdom */

/**
 * A metric card's line chart labels its gridlines compactly ("$10.5K"), and
 * in full when compact labels would repeat — "$1.1万" for both 10,500 and
 * 11,000 in Chinese with one decimal, or "100K" for every line of a flat
 * metric. When none of the weeks that fit its width has a number, it shows
 * what it is given for that instead of an empty plot.
 */
import React from "react";
import { render, screen } from "@testing-library/react";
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

describe("LineChart with no number in the weeks it draws", () => {
    const weekLabels = ["Oct 12", "Oct 19", "Oct 26", "Nov 2", "Nov 9", "Nov 16", "Nov 23"];
    // The only number is in the oldest week: on the axis, but cut off when the chart is narrow.
    const values = [120, null, null, null, null, null, null];

    /** The chart measures its own width; jsdom measures 0 unless told otherwise. */
    function measuring(width: number) {
        jest.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
            width,
            height: 190,
            top: 0,
            left: 0,
            right: width,
            bottom: 190,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        });
    }

    function lineChart() {
        render(
            <LineChart
                weekLabels={weekLabels}
                values={values}
                format={String}
                maxWeeks={8}
                label="Signups by week"
                empty={<p>No numbers in these weeks</p>}
            />
        );
    }

    afterEach(() => jest.restoreAllMocks());

    it("shows what it is given instead of an empty plot when its weeks have no number", () => {
        measuring(330); // four weeks fit: the number's week is cut off

        lineChart();

        expect(screen.queryByRole("img", { name: "Signups by week" })).toBeNull();
        expect(screen.getByText("No numbers in these weeks")).toBeInTheDocument();
    });

    it("draws the line when the week with the number fits", () => {
        measuring(600); // all seven weeks fit

        lineChart();

        expect(screen.getByRole("img", { name: "Signups by week" })).toBeInTheDocument();
        expect(screen.queryByText("No numbers in these weeks")).toBeNull();
    });

    it("draws an empty plot as before when it is given nothing to show instead", () => {
        measuring(330);

        render(
            <LineChart
                weekLabels={weekLabels}
                values={values}
                format={String}
                maxWeeks={8}
                label="Signups by week"
            />
        );

        expect(screen.getByRole("img", { name: "Signups by week" })).toBeInTheDocument();
    });
});
