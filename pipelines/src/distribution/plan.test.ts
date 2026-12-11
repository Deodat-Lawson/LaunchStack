import { describe, expect, it } from "vitest";

import {
    buildPlanPrompt,
    planFromModel,
    planPlaybookFor,
    sanitizePlan,
    withQueries,
    type PlanInput,
} from "./plan";
import type { DiscoveryPlan } from "./types";

const input: PlanInput = {
    program: {
        id: "p",
        companyId: 1n,
        createdByUserId: "u",
        name: "EU coffee",
        offering: "Roasted specialty coffee",
        categories: ["coffee"],
        hsCodes: ["0901"],
        targetTerritories: [
            { country: "DE" },
            { country: "NL", region: "Amsterdam", radiusMeters: 15000 },
        ],
        partnerKinds: ["importer", "retailer"],
        constraints: null,
        knownPartnerDomains: [],
        customerDomains: [],
        intent: "partners",
        status: "active",
        createdAt: new Date(),
        updatedAt: null,
    },
    profile: {
        companyName: "Kohi Roasters",
        industry: "Food",
        identity: "Kohi Roasters — specialty roaster",
        knowledgeContext: "",
    },
    territories: [{ country: "DE" }, { country: "NL", region: "Amsterdam", radiusMeters: 15000 }],
    partnerKinds: ["importer", "retailer"],
    sources: { web: true, place: true, trade: false },
};

const plan: DiscoveryPlan = {
    adjacentBrands: ["Beta Roasters"],
    strategy: "Map Beta's channels first.",
    queries: [
        {
            kind: "web",
            territory: { country: "DE" },
            partnerKind: "importer",
            query: "Beta Roasters Importeur Deutschland",
            label: "brand-channel",
            rationale: "r",
        },
        {
            kind: "trade",
            territory: { country: "DE" },
            partnerKind: "importer",
            query: "coffee",
            label: "trade",
            rationale: "r",
        },
        {
            kind: "web",
            territory: { country: "FR" },
            partnerKind: "importer",
            query: "importateur café",
            label: "directory",
            rationale: "r",
        },
        {
            kind: "web",
            territory: { country: "DE" },
            partnerKind: "distributor",
            query: "Kaffee Großhandel",
            label: "directory",
            rationale: "r",
        },
        {
            kind: "place",
            territory: { country: "DE" },
            partnerKind: "retailer",
            query: "specialty coffee shop",
            label: "place",
            rationale: "r",
        },
        {
            kind: "place",
            territory: { country: "NL" },
            partnerKind: "retailer",
            query: "koffiebranderij",
            label: "place",
            rationale: "r",
            categoryIds: ["13035"],
        },
        {
            kind: "web",
            territory: { country: "DE" },
            partnerKind: "importer",
            query: "Kohi Roasters Deutschland",
            label: "brand-channel",
            rationale: "r",
        },
    ],
};

describe("sanitizePlan", () => {
    it("drops unavailable sources, foreign territories, unwanted kinds, country-only place queries and seller-named queries", () => {
        const out = sanitizePlan(plan, input);
        expect(out.queries.map(q => q.query)).toEqual([
            "Beta Roasters Importeur Deutschland",
            "koffiebranderij",
        ]);
    });
    it("snaps a country-only territory onto the program's territory so place queries inherit region and radius", () => {
        const out = sanitizePlan(plan, input);
        const place = out.queries.find(q => q.kind === "place")!;
        expect(place.territory).toEqual({
            country: "NL",
            region: "Amsterdam",
            radiusMeters: 15000,
        });
    });
});

describe("buildPlanPrompt", () => {
    it("names the available sources and every territory and kind", () => {
        const prompt = buildPlanPrompt(input);
        expect(prompt).toContain("web search (kind: web)");
        expect(prompt).toContain("place search");
        expect(prompt).not.toContain("kind: trade");
        expect(prompt).toContain("Amsterdam, NL");
        expect(prompt).toContain("importer, retailer");
    });
});

describe("plans for customers", () => {
    const customers: PlanInput = {
        ...input,
        program: {
            ...input.program,
            name: "Shipping lines",
            offering: "Risk intelligence for ocean freight",
            categories: ["shipping lines", "tanker operators", "commodity importers"],
            hsCodes: [],
            targetTerritories: [],
            partnerKinds: ["customer"],
        },
        territories: [],
        partnerKinds: ["customer"],
    };
    const q = (
        query: string,
        country: string,
        extra: Partial<DiscoveryPlan["queries"][0]> = {}
    ) => ({
        kind: "web" as const,
        territory: { country },
        partnerKind: "distributor" as const,
        query,
        label: "company",
        rationale: "r",
        ...extra,
    });

    it("uses the customer playbook and asks the planner to choose countries", () => {
        expect(planPlaybookFor(["customer"]).name).toBe("plan-customer");
        expect(planPlaybookFor(["distributor"]).name).toBe("plan");
        const prompt = buildPlanPrompt(customers);
        expect(prompt).toContain(
            "Buyer types: shipping lines, tanker operators, commodity importers"
        );
        expect(prompt).toContain("Territories: anywhere in the world");
    });

    it("keeps any country worldwide, drops channel searches, and files everything as customer", () => {
        const cleaned = sanitizePlan(
            {
                adjacentBrands: [],
                strategy: "",
                queries: [
                    q("container shipping lines in Greece", "GR"),
                    q("tanker operators in Norway", "NO"),
                    q("distributors of maritime software in Singapore", "SG"),
                    q("Windward resellers", "US", { label: "brand-channel" }),
                    q("commodity importers in Switzerland", "CH"),
                    q("logistics firms running distribution centres in Germany", "DE"),
                ],
            },
            customers
        );
        expect(cleaned.queries.map(x => x.query)).toEqual([
            "container shipping lines in Greece",
            "tanker operators in Norway",
            // Importers are a buyer type here, so they stay.
            "commodity importers in Switzerland",
            "logistics firms running distribution centres in Germany",
        ]);
        expect(new Set(cleaned.queries.map(x => x.partnerKind))).toEqual(new Set(["customer"]));
    });

    it("still keeps a named segment to its places", () => {
        const cleaned = sanitizePlan(
            {
                adjacentBrands: [],
                strategy: "",
                queries: [
                    q("shipping lines in Greece", "GR"),
                    q("shipping lines in Germany", "DE"),
                ],
            },
            { ...customers, territories: [{ country: "DE" }] }
        );
        expect(cleaned.queries.map(x => x.query)).toEqual(["shipping lines in Germany"]);
    });
});

describe("a plan the model wrote", () => {
    it("reads a country's name as its code, and drops only the queries it cannot read", () => {
        const parsed = planFromModel({
            adjacentBrands: [],
            strategy: "",
            queries: [
                {
                    kind: "web",
                    territory: { country: "Singapore" },
                    partnerKind: "customer",
                    query: "container shipping lines in Singapore",
                    label: "company",
                    rationale: "r",
                },
                // As the live model writes it: the territory a string, no rationale.
                {
                    kind: "web",
                    territory: "GR",
                    partnerKind: "customer",
                    query: "tanker operators in Athens",
                    label: "company",
                },
                {
                    kind: "web",
                    territory: { country: "Atlantis" },
                    partnerKind: "customer",
                    query: "shipping lines in Atlantis",
                    label: "company",
                    rationale: "r",
                },
            ],
        });
        expect(parsed.queries.map(q => q.territory.country)).toEqual(["SG", "GR"]);
        expect(
            planFromModel({
                queries: [
                    {
                        kind: "web",
                        territory: "UK",
                        partnerKind: "customer",
                        query: "ship managers in London",
                    },
                ],
            }).queries[0]!.territory.country
        ).toBe("GB");
        expect(parsed.queries[1]!.rationale).toBe("");
        expect(() => planFromModel({ queries: [] })).toThrow(/no usable search query/);
    });
});

describe("a plan with nothing left to search", () => {
    it("fails the run with a sentence instead of searching nothing", () => {
        const onlyChannels = sanitizePlan(
            {
                adjacentBrands: [],
                strategy: "",
                queries: [
                    {
                        kind: "web",
                        territory: { country: "DE" },
                        partnerKind: "customer",
                        query: "distributors of maritime software in Germany",
                        label: "company",
                        rationale: "r",
                    },
                ],
            },
            {
                ...input,
                program: {
                    ...input.program,
                    categories: ["shipping lines"],
                    partnerKinds: ["customer"],
                },
                territories: [{ country: "DE" }],
                partnerKinds: ["customer"],
            }
        );
        expect(onlyChannels.queries).toEqual([]);
        expect(() => withQueries(onlyChannels)).toThrow(/no search this run can use/);
    });
});
