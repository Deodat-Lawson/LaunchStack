import { describe, expect, it } from "vitest";
import {
    formatCompanyIdentity,
    formatCompanyProfileLines,
    formatMetadataContext,
    MIN_CONFIDENCE,
    readFact,
} from "@launchstack/tools/company-context";
import type { CompanyMetadataJSON, MetadataFact } from "@launchstack/tools/company-context/schema";

function fact<T>(value: T, overrides: Partial<MetadataFact<T>> = {}): MetadataFact<T> {
    return {
        value,
        visibility: "public",
        usage: "outreach_ok",
        confidence: 0.9,
        priority: "normal",
        status: "active",
        last_updated: "2026-08-01T00:00:00Z",
        sources: [],
        ...overrides,
    };
}

function emptyMetadata(): CompanyMetadataJSON {
    return {
        schema_version: "1.0.0",
        company_id: "1",
        updated_at: "2026-08-01T00:00:00Z",
        company: {},
        people: [],
        services: [],
        markets: {},
        projects: [],
        policies: {},
        legal: [],
        provenance: {
            total_documents_processed: 0,
            extraction_model: "test",
            extraction_version: "test",
        },
    };
}

describe("readFact", () => {
    it("returns the value for an active, confident fact", () => {
        expect(readFact(fact("Acme"))).toBe("Acme");
    });

    it("rejects missing, non-active, and low-confidence facts", () => {
        expect(readFact(undefined)).toBeUndefined();
        expect(readFact(fact("Acme", { status: "deprecated" }))).toBeUndefined();
        expect(readFact(fact("Acme", { confidence: MIN_CONFIDENCE - 0.01 }))).toBeUndefined();
    });

    it("accepts a fact exactly at the threshold", () => {
        expect(readFact(fact("Acme", { confidence: MIN_CONFIDENCE }))).toBe("Acme");
    });
});

describe("formatMetadataContext", () => {
    it("renders sections only for populated, confident data", () => {
        const md = emptyMetadata();
        md.company.name = fact("Acme Robotics");
        md.company.industry = fact("Robotics");
        md.services = [
            { name: fact("Arm assembly"), description: fact("Robotic arm assembly lines") },
            // Low-confidence service must be dropped entirely.
            { name: fact("Secret project", { confidence: 0.1 }) },
        ];
        md.markets = { primary: [fact("Manufacturing")] };

        const text = formatMetadataContext(md);

        expect(text).toContain("=== Company ===");
        expect(text).toContain("Name: Acme Robotics");
        expect(text).toContain("Industry: Robotics");
        expect(text).toContain("=== Services & Products ===");
        expect(text).toContain("- Arm assembly: Robotic arm assembly lines");
        expect(text).not.toContain("Secret project");
        expect(text).toContain("Primary markets: Manufacturing");
        // No people/projects/policies sections when those are empty.
        expect(text).not.toContain("=== Key People ===");
        expect(text).not.toContain("=== Projects & Outcomes ===");
        expect(text).not.toContain("=== Policies & Certifications ===");
    });
});

describe("formatCompanyIdentity", () => {
    it("emits only the lines that have data", () => {
        expect(
            formatCompanyIdentity({
                name: "Acme",
                description: "",
                industry: "Robotics",
                numberOfEmployees: "11-50",
                categories: [],
            })
        ).toBe("Company: Acme.\nIndustry: Robotics");
    });

    it("joins categories on one line", () => {
        expect(
            formatCompanyIdentity({
                name: "Acme",
                description: "Robots",
                industry: "",
                numberOfEmployees: null,
                categories: ["a", "b"],
            })
        ).toBe("Company: Acme.\nDescription: Robots\nCategories: a, b");
    });
});

describe("formatCompanyProfileLines", () => {
    const identity = {
        name: "LaunchStack Dev",
        description:
            "LaunchStack Dev is a shared workspace, e.g. for a team's documents. It is built for small operations teams.\nHarbor is the name of its Q4 release: it adds an importer, and moves billing to per-seat plans.",
        industry: "Software",
        numberOfEmployees: "11-50",
        // Folder names, not statements about the company.
        categories: ["Contracts", "HR"],
    };

    it("turns the company row into lines, the description one sentence each", () => {
        expect(formatCompanyProfileLines(identity, null)).toEqual([
            { label: "Company name", text: "LaunchStack Dev" },
            {
                label: "Company description",
                text: "LaunchStack Dev is a shared workspace, e.g. for a team's documents.",
            },
            { label: "Company description", text: "It is built for small operations teams." },
            {
                label: "Company description",
                text: "Harbor is the name of its Q4 release: it adds an importer, and moves billing to per-seat plans.",
            },
            { label: "Industry / sector", text: "Software" },
            { label: "Employee count range", text: "11-50" },
        ]);
    });

    it("splits Chinese prose on its own full stops", () => {
        const lines = formatCompanyProfileLines(
            { ...identity, description: "我们为小团队做文档工作区。Harbor 是第四季度的版本！" },
            null
        );
        expect(lines.filter(l => l.label === "Company description").map(l => l.text)).toEqual([
            "我们为小团队做文档工作区。",
            "Harbor 是第四季度的版本！",
        ]);
    });

    it("adds every section the generator's DNA reads from the profile, through the same gate", () => {
        const md = emptyMetadata();
        md.company.name = fact("LaunchStack Dev");
        md.company.description = fact("A workspace for documents. Answers carry citations.");
        md.company.industry = fact("Software");
        md.company.headquarters = fact("Singapore");
        md.profile = {
            summary: fact("A document workspace for small teams."),
            facts: { mission: { ...fact("Make company knowledge answerable"), label: "Mission" } },
        };
        md.services = [
            { name: fact("Harbor"), description: fact("The Q4 release") },
            { name: fact("Hidden", { confidence: 0.1 }) },
        ];
        md.projects = [{ name: fact("Importer"), status: fact("In beta") }];
        md.people = [{ name: fact("Ada Wong"), role: fact("Founder") }];
        md.markets = { primary: [fact("Operations teams")], geographies: [fact("Asia")] };
        md.policies = {
            soc2: fact("Audit planned for 2027"),
            old: fact("x", { status: "deprecated" }),
        };

        const lines = formatCompanyProfileLines(
            { ...identity, description: "", numberOfEmployees: null },
            md
        );

        expect(lines).toEqual([
            { label: "Company name", text: "LaunchStack Dev" },
            // The company row first; the same industry from the profile is not repeated.
            { label: "Industry / sector", text: "Software" },
            { label: "Summary", text: "A document workspace for small teams." },
            { label: "Description", text: "A workspace for documents." },
            { label: "Description", text: "Answers carry citations." },
            { label: "Headquarters", text: "Singapore" },
            { label: "Profile", text: "Mission: Make company knowledge answerable" },
            { label: "Services & Products", text: "Harbor: The Q4 release" },
            { label: "Projects & Outcomes", text: "Importer: In beta" },
            { label: "Key People", text: "Ada Wong (Founder)" },
            { label: "Markets", text: "Primary markets: Operations teams" },
            { label: "Markets", text: "Geographies: Asia" },
            { label: "Policies & Certifications", text: "soc2: Audit planned for 2027" },
        ]);
        // Every statement comes from the block the DNA stage is shown.
        const context = formatMetadataContext(md);
        for (const line of lines.slice(2)) expect(context).toContain(line.text);
    });

    it("is empty when the profile says nothing beyond the company's name", () => {
        const bare = { ...identity, description: "", industry: "", numberOfEmployees: null };
        expect(formatCompanyProfileLines(bare, null)).toEqual([]);
        const md = emptyMetadata();
        md.company.name = fact("LaunchStack Dev");
        expect(formatCompanyProfileLines(bare, md)).toEqual([]);
    });

    it("leaves out the placeholder name of a missing company row", () => {
        const lines = formatCompanyProfileLines({ ...identity, name: "Unknown Company" }, null);
        expect(lines[0]).toEqual({
            label: "Company description",
            text: "LaunchStack Dev is a shared workspace, e.g. for a team's documents.",
        });
    });

    it("cuts an overlong statement and stops at the profile's size limit", () => {
        const md = emptyMetadata();
        md.services = Array.from({ length: 40 }, (_, i) => ({
            name: fact(`Service ${i}`),
            description: fact("d".repeat(900)),
        }));
        const lines = formatCompanyProfileLines(identity, md);
        const services = lines.filter(l => l.label === "Services & Products");
        expect(services[0]!.text).toHaveLength(600);
        expect(services[0]!.text.endsWith("…")).toBe(true);
        // The company row comes first, so the description survives the cut.
        expect(lines[1]!.label).toBe("Company description");
        expect(services.length).toBeGreaterThan(5);
        expect(services.length).toBeLessThan(40);
        expect(lines.reduce((n, l) => n + l.text.length, 0)).toBeLessThanOrEqual(8_000 + 15);
    });
});
