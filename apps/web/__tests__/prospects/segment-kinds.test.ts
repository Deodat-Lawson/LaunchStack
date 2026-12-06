/**
 * Segments look for customers. A segment the New segment form stored before
 * customers were a kind (distributor + retailer + wholesaler) reads as a
 * customer segment wherever the app shows or runs its kinds; its headline
 * names the buyer types the member typed rather than the word "Customers";
 * a segment with no territory reads as Worldwide; and company text from the
 * company index reads without its markdown.
 */
import type {
    PartnerOrgRecord,
    ProgramRecord,
    RelationshipRecord,
} from "@launchstack/pipelines/distribution/types";
import type { PartnerListItem } from "@launchstack/pipelines/distribution/db";

import { copy, type Copy } from "~/i18n/copy";
import { wordCopy } from "~/i18n/translate";
import {
    profileClaims,
    segmentFields,
    toCompanyRow,
    toSegmentSummary,
    whyOf,
} from "~/server/prospects/adapter";
import { segmentKinds } from "~/server/prospects/segment-kinds";

const en = (c: Copy | null | undefined) => (c ? wordCopy(c, "en") : null);
const zh = (c: Copy | null | undefined) => (c ? wordCopy(c, "zh-CN") : null);

const program = (over: Partial<ProgramRecord> = {}): ProgramRecord => ({
    id: "prog-1",
    companyId: 1n,
    createdByUserId: "u1",
    name: "Shipping · Worldwide",
    offering: "Maritime risk intelligence",
    categories: ["shipping lines", "ports", "freight forwarders"],
    hsCodes: [],
    targetTerritories: [{ country: "NL" }, { country: "SG" }],
    partnerKinds: ["customer"],
    constraints: null,
    knownPartnerDomains: [],
    customerDomains: [],
    intent: "partners",
    status: "active",
    createdAt: new Date("2026-11-01T00:00:00Z"),
    updatedAt: null,
    ...over,
});

describe("segmentKinds", () => {
    it("reads what the form used to store, in any order, as customers", () => {
        expect(segmentKinds({ partnerKinds: ["distributor", "retailer", "wholesaler"] })).toEqual([
            "customer",
        ]);
        expect(segmentKinds({ partnerKinds: ["wholesaler", "distributor", "retailer"] })).toEqual([
            "customer",
        ]);
    });

    it("keeps any other set of kinds as it is", () => {
        expect(segmentKinds({ partnerKinds: ["customer"] })).toEqual(["customer"]);
        expect(segmentKinds({ partnerKinds: ["distributor"] })).toEqual(["distributor"]);
        expect(segmentKinds({ partnerKinds: ["distributor", "retailer"] })).toEqual([
            "distributor",
            "retailer",
        ]);
        expect(
            segmentKinds({ partnerKinds: ["distributor", "retailer", "wholesaler", "importer"] })
        ).toEqual(["distributor", "retailer", "wholesaler", "importer"]);
    });

    it("returns a copy, never the program's own list", () => {
        const record = { partnerKinds: ["distributor" as const] };
        segmentKinds(record).push("customer");
        expect(record.partnerKinds).toEqual(["distributor"]);
    });
});

describe("a customer segment on screen", () => {
    it("names the first two buyer types in its headline and subtitle", () => {
        const summary = toSegmentSummary(program(), [], 3);
        expect(summary.headline).toBe("shipping lines, ports in NL and SG");
        expect(summary.subtitle).toBe("NL, SG · shipping lines, ports");
        expect(summary.words).toEqual({
            kinds: [
                copy("growth.server.segment.kind", { kind: "shipping lines" }),
                copy("growth.server.segment.kind", { kind: "ports" }),
            ],
            countries: ["NL", "SG"],
        });
        // Free text is worded as typed, in either language.
        expect(summary.words!.kinds.map(zh)).toEqual(["shipping lines", "ports"]);
    });

    it("says Customers when the member named no buyer type", () => {
        const summary = toSegmentSummary(program({ categories: [] }), [], 3);
        expect(summary.headline).toBe("Customers in NL and SG");
        expect(summary.words!.kinds.map(en)).toEqual(["Customers"]);
        expect(summary.words!.kinds.map(zh)).toEqual(["客户"]);
    });

    it("reads a segment the old form stored the same way, and runs it as customers", () => {
        const legacy = program({ partnerKinds: ["distributor", "retailer", "wholesaler"] });
        expect(toSegmentSummary(legacy, [], 3).headline).toBe("shipping lines, ports in NL and SG");
        const buyerType = segmentFields(legacy).find(f => f.key === "archetype")!;
        expect(buyerType.value).toEqual(["Customers"]);
        expect((buyerType.valueCopy as Copy[]).map(en)).toEqual(["Customers"]);
        expect((buyerType.valueCopy as Copy[]).map(zh)).toEqual(["客户"]);
    });

    it("keeps a reseller program's kinds as kinds", () => {
        const resellers = program({ partnerKinds: ["distributor", "retailer"] });
        expect(toSegmentSummary(resellers, [], 3).headline).toBe(
            "Distributors, Retailers in NL and SG"
        );
    });

    it("words a buyer type that shares a name with an object property as it is", () => {
        const odd = program({ categories: ["constructor", "toString"] });
        expect(toSegmentSummary(odd, [], 3).headline).toBe("constructor, toString in NL and SG");
    });
});

describe("a worldwide segment on screen", () => {
    const worldwide = program({ targetTerritories: [] });

    it("says Worldwide in its headline, subtitle and words", () => {
        const summary = toSegmentSummary(worldwide, [], 3);
        expect(summary.headline).toBe("shipping lines, ports worldwide");
        expect(summary.subtitle).toBe("Worldwide · shipping lines, ports");
        expect(summary.words).toMatchObject({ countries: [], worldwide: true });
    });

    it("shows Where as Worldwide, worded in the reader's language, and saved back as typed", () => {
        const where = segmentFields(worldwide).find(f => f.key === "geographies")!;
        expect(where.value).toEqual(["Worldwide"]);
        expect(where.editable).toBe(true);
        expect((where.valueCopy as Copy[]).map(en)).toEqual(["Worldwide"]);
        expect((where.valueCopy as Copy[]).map(zh)).toEqual(["全球"]);
        // A segment with places carries no worded value: the codes are the value.
        const named = segmentFields(program()).find(f => f.key === "geographies")!;
        expect(named.value).toEqual(["NL", "SG"]);
        expect(named.valueCopy).toBeUndefined();
    });
});

describe("company text from the company index", () => {
    const org = (description: string | null): PartnerOrgRecord => ({
        id: "org-1",
        companyId: 1n,
        resolveKey: "d:desmi.com",
        name: "DESMI",
        domain: "desmi.com",
        country: "DK",
        region: null,
        city: null,
        lat: null,
        lng: null,
        roles: [],
        categories: [],
        sizeBand: null,
        description,
        kgEntityId: null,
        firstSeenRunId: null,
        lastEnrichedAt: null,
        createdAt: new Date(),
        updatedAt: null,
    });
    const rel = (over: Partial<RelationshipRecord> = {}): RelationshipRecord =>
        ({
            id: "rel-1",
            companyId: 1n,
            programId: "prog-1",
            orgId: "org-1",
            kind: "customer",
            territory: { country: "DK" },
            stage: "lead",
            fitScore: 64,
            fitRationale: null,
            fitBreakdown: null,
            riskFlags: [],
            screening: null,
            dossier: null,
            ownerUserId: null,
            nextAction: null,
            nextActionAt: null,
            lastActivityAt: null,
            dossierDocumentId: null,
            source: "discovery",
            stageChangedAt: new Date(),
            createdAt: new Date(),
            updatedAt: null,
            ...over,
        }) as RelationshipRecord;
    const item = (description: string | null, over: Partial<RelationshipRecord> = {}) =>
        ({
            relationship: rel(over),
            org: org(description),
            evidenceCount: 0,
            stale: false,
        }) as PartnerListItem;
    const raw =
        "# DESMI DESMI is a Industrial Machinery Manufacturing company. DESMI makes pumps for ships. ## About DESMI Founded 1834.";

    it("drops the heading and the doubled name from a stored description", () => {
        expect(whyOf(item(raw))).toBe(
            "DESMI is a Industrial Machinery Manufacturing company. DESMI makes pumps for ships. About DESMI Founded 1834."
        );
        const row = toCompanyRow(item(raw), { latestRunId: null, excludedDomains: new Set() });
        expect(row.why.startsWith("DESMI is a")).toBe(true);
        expect(row.whyCopy).toBeNull();
    });

    it("cleans a profile summary that repeats it, in the row and on the company page", () => {
        const dossier = { summary: raw } as RelationshipRecord["dossier"];
        expect(whyOf(item(null, { dossier }))).toBe(
            "DESMI is a Industrial Machinery Manufacturing company."
        );
        const claims = profileClaims(
            rel({
                dossier: {
                    summary: raw,
                    brandsCarried: [],
                    territories: [],
                    retailCoverage: [],
                    certifications: [],
                    openQuestions: [],
                } as unknown as RelationshipRecord["dossier"],
            }),
            [],
            "DESMI"
        );
        expect(claims.about[0]!.text.startsWith("DESMI is a")).toBe(true);
    });

    it("still says the company is not profiled when there is nothing of its own", () => {
        const row = toCompanyRow(item(null), { latestRunId: null, excludedDomains: new Set() });
        expect(row.why).toBe("Not profiled yet");
        expect(en(row.whyCopy)).toBe("Not profiled yet");
    });
});
