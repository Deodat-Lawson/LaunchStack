import { describe, expect, it } from "vitest";

import { computeFit, deriveRiskFlags, templateRationale } from "./score";
import { lexicalRelevance } from "./semantic";
import type { Dossier, PartnerOrgRecord, ProgramRecord } from "./types";

const program: ProgramRecord = {
    id: "p1",
    companyId: 1n,
    createdByUserId: "u",
    name: "EU specialty coffee",
    offering: "Single-origin roasted coffee beans and drip bags for specialty retail",
    categories: ["specialty coffee", "roasted coffee"],
    hsCodes: ["0901"],
    targetTerritories: [
        { country: "DE" },
        { country: "NL", region: "Amsterdam", radiusMeters: 20000 },
    ],
    partnerKinds: ["importer", "distributor", "retailer"],
    constraints: null,
    knownPartnerDomains: [],
    customerDomains: [],
    intent: "partners",
    status: "active",
    createdAt: new Date("2026-09-01T00:00:00Z"),
    updatedAt: null,
};

function org(overrides: Partial<PartnerOrgRecord> = {}): PartnerOrgRecord {
    return {
        id: "o1",
        companyId: 1n,
        resolveKey: "d:acme-import.de",
        name: "Acme Import GmbH",
        domain: "acme-import.de",
        country: "DE",
        region: null,
        city: null,
        lat: null,
        lng: null,
        roles: ["importer"],
        categories: ["coffee", "tea"],
        sizeBand: null,
        description: "Importer and distributor of specialty coffee and tea for the German market",
        kgEntityId: null,
        firstSeenRunId: null,
        lastEnrichedAt: null,
        createdAt: new Date(),
        updatedAt: null,
        ...overrides,
    };
}

const dossier: Dossier = {
    summary:
        "Acme imports specialty coffee from Latin America and distributes to independent cafés across Germany. It carries three adjacent roasters.",
    roles: ["importer", "distributor"],
    brandsCarried: [
        { brand: "Beta Roasters", evidenceIds: [1] },
        { brand: "Gamma Coffee", evidenceIds: [2] },
    ],
    territories: [{ territory: "Germany", evidenceIds: [1] }],
    retailCoverage: [{ account: "Independent cafés", evidenceIds: [3] }],
    certifications: [{ certification: "EU organic", evidenceIds: [4] }],
    decisionMakers: [{ title: "Head of Purchasing", evidenceIds: [5] }],
    contactChannels: [{ channel: "email", value: "import@acme-import.de", evidenceIds: [5] }],
    risks: [],
    sizeBand: "small",
    openQuestions: [],
};

const now = new Date("2026-09-03T00:00:00Z");

describe("computeFit", () => {
    it("scores a strong, fresh, well-evidenced match high and explains it", () => {
        const fit = computeFit({
            program,
            org: org(),
            kind: "importer",
            territory: { country: "DE" },
            dossier,
            evidenceCount: 12,
            newestEvidenceAt: new Date("2026-09-01T00:00:00Z"),
            knownEntity: true,
            sellerName: "Kōhī Roasters",
            now,
        });
        expect(fit.total).toBeGreaterThanOrEqual(85);
        expect(fit.roleMatch).toBe(20);
        expect(fit.territoryMatch).toBe(20);
        expect(fit.knownSignal).toBe(10);
        expect(fit.excludedBecause).toBeUndefined();
    });

    it("is deterministic", () => {
        const args = {
            program,
            org: org(),
            kind: "importer" as const,
            territory: { country: "DE" },
            dossier,
            evidenceCount: 5,
            newestEvidenceAt: now,
            knownEntity: false,
            sellerName: "x",
            now,
        };
        expect(computeFit(args)).toEqual(computeFit(args));
    });

    it("zeroes the seller itself and named competitors", () => {
        expect(
            computeFit({
                program,
                org: org({ name: "Kōhī Roasters" }),
                kind: "importer",
                territory: null,
                dossier: null,
                evidenceCount: 0,
                newestEvidenceAt: null,
                knownEntity: false,
                sellerName: "Kōhī Roasters",
                now,
            }).total
        ).toBe(0);
        const fit = computeFit({
            program,
            org: org({ name: "Rival Roasters" }),
            kind: "importer",
            territory: null,
            dossier: null,
            evidenceCount: 0,
            newestEvidenceAt: null,
            knownEntity: false,
            sellerName: "x",
            competitorNames: ["Rival Roasters"],
            now,
        });
        expect(fit.total).toBe(0);
        expect(fit.excludedBecause).toMatch(/competitor/);
    });

    it("penalises wrong territory, unconfirmed role and thin, stale evidence", () => {
        const fit = computeFit({
            program,
            org: org({
                country: "FR",
                roles: ["retailer"],
                categories: [],
                description: "Furniture",
            }),
            kind: "importer",
            territory: { country: "DE" },
            dossier: null,
            evidenceCount: 1,
            newestEvidenceAt: new Date("2023-01-01T00:00:00Z"),
            knownEntity: false,
            sellerName: "x",
            now,
        });
        expect(fit.territoryMatch).toBe(0);
        expect(fit.roleMatch).toBe(0);
        expect(fit.freshness).toBe(0);
        expect(fit.total).toBeLessThan(25);
    });

    it("credits each of the segment's categories by the words the organisation actually uses", () => {
        const base = {
            program,
            kind: "retailer" as const,
            territory: { country: "NL" },
            dossier: null,
            evidenceCount: 5,
            newestEvidenceAt: now,
            knownEntity: false,
            sellerName: "x",
            now,
        };
        const cafe = computeFit({
            ...base,
            org: org({
                name: "Coffee House",
                country: "NL",
                roles: ["retailer"],
                categories: ["cafe", "coffee_shop"],
                description: "A neighbourhood café serving specialty coffee from local roasters.",
            }),
        });
        const cannabis = computeFit({
            ...base,
            org: org({
                name: "Coffeeshop Roxy",
                country: "NL",
                roles: ["retailer"],
                categories: ["cannabis"],
                description: "Coffeeshop in the centre of Amsterdam, open daily.",
            }),
        });
        // "specialty coffee" in full and "roasted coffee" by half: 0.75, boosted to full marks.
        expect(cafe.categoryOverlap).toBe(25);
        expect(cannabis.categoryOverlap).toBe(0);
        expect(cafe.total).toBeGreaterThan(cannabis.total);
    });

    it("treats plurals and accents as the same word and ignores function words", () => {
        const fit = computeFit({
            program: { ...program, categories: ["coffee roasters", "cafés and bars"] },
            org: org({ categories: [], description: "Roaster, café" }),
            kind: "retailer",
            territory: null,
            dossier: null,
            evidenceCount: 0,
            newestEvidenceAt: null,
            knownEntity: false,
            sellerName: "x",
            now,
        });
        // roasters→roaster but not coffee (½); cafés→cafe but not bars, "and" not counted (½): 0.5 × 1.5 × 25.
        expect(fit.categoryOverlap).toBe(19);
    });

    it("never exceeds 100 or drops below 0", () => {
        const fit = computeFit({
            program,
            org: org(),
            kind: "importer",
            territory: { country: "DE" },
            dossier,
            evidenceCount: 100,
            newestEvidenceAt: now,
            knownEntity: true,
            sellerName: "x",
            now,
        });
        expect(fit.total).toBeLessThanOrEqual(100);
        expect(fit.total).toBeGreaterThanOrEqual(0);
    });
});

describe("the fit check's no after research", () => {
    it("zeroes the score and keeps the reason, however well the rest fits", () => {
        const fit = computeFit({
            program,
            org: org(),
            kind: "importer",
            territory: { country: "DE" },
            dossier,
            evidenceCount: 12,
            newestEvidenceAt: new Date("2026-09-01T00:00:00Z"),
            knownEntity: false,
            sellerName: "Kōhī Roasters",
            relevance: 1,
            rejectedBecause: "It closed in June 2025.",
            now,
        });
        expect(fit.total).toBe(0);
        expect(fit.excludedBecause).toBe("It closed in June 2025.");
        expect(
            deriveRiskFlags({ dossier, breakdown: fit, evidenceCount: 12, budgetExhausted: false })
        ).toContain("excluded: It closed in June 2025.");
    });
});

describe("territory points when a city was asked for", () => {
    const score = (over: Partial<PartnerOrgRecord>) =>
        computeFit({
            program,
            org: org({ country: "US", region: null, city: null, ...over }),
            kind: "importer",
            territory: { country: "US", region: "Baltimore" },
            dossier: null,
            evidenceCount: 3,
            newestEvidenceAt: null,
            knownEntity: false,
            sellerName: "Kōhī Roasters",
            relevance: 1,
            now,
        }).territoryMatch;

    it("gives full points in the city, half for the right country alone, none elsewhere", () => {
        expect(score({ region: "Baltimore" })).toBe(20);
        expect(score({})).toBe(10);
        expect(score({ city: "San Francisco" })).toBe(0);
    });
});

describe("relevance scales the score", () => {
    // A readable website in the right country with fresh evidence used to
    // reach ~40-45 with zero topic overlap and sit among real prospects.
    const offTopic = org({
        name: "Mango",
        domain: "trymango.example",
        roles: [],
        categories: ["B2B", "Productivity"],
        description: "AI meeting notes for remote teams",
    });

    it("gives a company unrelated to the segment nothing for its website alone", () => {
        const fit = computeFit({
            program,
            org: offTopic,
            kind: "importer",
            territory: { country: "DE" },
            dossier: null,
            evidenceCount: 12,
            newestEvidenceAt: new Date("2026-09-01T00:00:00Z"),
            knownEntity: false,
            sellerName: "Kōhī Roasters",
            now,
        });
        expect(fit.categoryOverlap).toBe(0);
        expect(fit.total).toBe(0);
        expect(
            deriveRiskFlags({
                dossier: null,
                breakdown: fit,
                evidenceCount: 12,
                budgetExhausted: false,
            })
        ).toContain("nothing in common with what you sell");
    });

    it("counts territory, evidence and the rest in full for a relevant company", () => {
        const fit = computeFit({
            program,
            org: org(),
            kind: "importer",
            territory: { country: "DE" },
            dossier,
            evidenceCount: 12,
            newestEvidenceAt: new Date("2026-09-01T00:00:00Z"),
            knownEntity: false,
            sellerName: "Kōhī Roasters",
            now,
        });
        expect(fit.total).toBeGreaterThan(40);
    });

    it("takes relevance by meaning when it is given, over shared words", () => {
        const base = {
            program,
            kind: "importer" as const,
            territory: { country: "DE" },
            dossier: null,
            evidenceCount: 12,
            newestEvidenceAt: new Date("2026-09-01T00:00:00Z"),
            knownEntity: false,
            sellerName: "Kōhī Roasters",
            now,
        };
        // No shared word with the segment, but a real buyer by meaning.
        const cafe = org({
            name: "Café Lisboa",
            categories: ["amenity=cafe"],
            description: "Espresso bar",
        });
        expect(computeFit({ ...base, org: cafe }).categoryOverlap).toBe(0);
        const byMeaning = computeFit({ ...base, org: cafe, relevance: 1 });
        expect(byMeaning.categoryOverlap).toBe(25);
        expect(byMeaning.total).toBeGreaterThan(40);
        // Half a real buyer's relevance already counts the rest in full.
        const half = computeFit({ ...base, org: cafe, relevance: 0.5 });
        expect(half.total - half.categoryOverlap).toBe(byMeaning.total - byMeaning.categoryOverlap);
    });

    it("falls back to the company's own words without an embedder", () => {
        expect(lexicalRelevance(program, ["Mango", "AI meeting notes"])).toBe(0);
        expect(lexicalRelevance(program, ["Specialty coffee importer"])).toBeGreaterThan(0);
    });
});

describe("risk flags and rationale", () => {
    it("derives flags deterministically from the inputs", () => {
        const breakdown = computeFit({
            program,
            org: org(),
            kind: "importer",
            territory: { country: "DE" },
            dossier: null,
            evidenceCount: 0,
            newestEvidenceAt: null,
            knownEntity: false,
            sellerName: "x",
            now,
        });
        const flags = deriveRiskFlags({
            dossier: null,
            breakdown,
            evidenceCount: 0,
            budgetExhausted: true,
        });
        expect(flags).toContain("no evidence recorded");
        expect(flags).toContain("research budget exhausted");
    });
    it("writes a template rationale that names the strongest and weakest factor", () => {
        const breakdown = computeFit({
            program,
            org: org(),
            kind: "importer",
            territory: { country: "DE" },
            dossier,
            evidenceCount: 12,
            newestEvidenceAt: now,
            knownEntity: false,
            sellerName: "x",
            now,
        });
        const text = templateRationale({
            breakdown,
            orgName: "Acme Import GmbH",
            kind: "importer",
        });
        expect(text).toMatch(/scores \d+\/100/);
        expect(text).toMatch(/Strongest:/);
        expect(text).toMatch(/Main reservation:/);
    });
});

describe("customers", () => {
    const customers: ProgramRecord = {
        ...program,
        offering: "Risk intelligence for ocean freight",
        categories: ["shipping lines"],
        targetTerritories: [],
        partnerKinds: ["customer"],
    };
    const line = org({ roles: [], country: "GR", description: "Container shipping line." });
    const base = {
        program: customers,
        org: line,
        kind: "customer" as const,
        territory: null,
        dossier: null,
        evidenceCount: 6,
        newestEvidenceAt: new Date(),
        knownEntity: false,
        sellerName: "Globot",
        relevance: 0.6,
    };

    it("confirms the role from the fit check's yes, never from being a distributor", () => {
        expect(computeFit({ ...base, fitConfirmed: true }).roleMatch).toBe(20);
        expect(computeFit(base).roleMatch).toBe(10);
        expect(computeFit({ ...base, relevance: 0.3 }).roleMatch).toBe(0);
        const asDistributor = org({ roles: ["distributor"], country: "GR" });
        expect(computeFit({ ...base, org: asDistributor, relevance: 0.3 }).roleMatch).toBe(0);
    });

    it("counts anywhere as inside a worldwide segment", () => {
        expect(computeFit(base).territoryMatch).toBe(20);
        expect(computeFit({ ...base, org: org({ country: null }) }).territoryMatch).toBe(20);
    });
});
