import { describe, expect, it } from "vitest";

import { cleanCompanyText, readCompanyRecord } from "./company-text";

describe("company index text", () => {
    it("drops the heading and the doubled name, and reads the industry", () => {
        const record = readCompanyRecord(
            "# DESMI DESMI is a Industrial Machinery Manufacturing company. DESMI specializes in pump solutions for marine and process industry. ## About DESMI",
            "DESMI"
        );
        expect(record.industry).toBe("Industrial Machinery Manufacturing");
        expect(record.description).toBe(
            "DESMI specializes in pump solutions for marine and process industry. About DESMI"
        );
    });

    it("keeps the industry sentence when nothing else is said", () => {
        expect(
            readCompanyRecord("# Acme Acme is a Software company. Founded 2011.", "Acme")
        ).toEqual({
            description: "Acme is a Software company. Founded 2011.",
            industry: "Software",
        });
    });

    it("leaves ordinary text alone", () => {
        expect(cleanCompanyText("We roast coffee in Amsterdam.", "Kohi")).toBe(
            "We roast coffee in Amsterdam."
        );
        expect(readCompanyRecord("We roast coffee.", null)).toEqual({
            description: "We roast coffee.",
            industry: null,
        });
    });
});
