/**
 * Every way research found to reach a company. Mailboxes stay people as
 * before; a decision maker the company's own pages name is a person with no
 * email yet; one known only by title is "who decides"; and every route that
 * is not an email (a phone number, a contact page or form, a desk) is listed
 * on the company page with its evidence. Counts include the named people.
 */
import type {
    EvidenceRecord,
    PartnerOrgRecord,
    RelationshipRecord,
    RunRecord,
} from "@launchstack/pipelines/distribution/types";
import type { PartnerListItem } from "@launchstack/pipelines/distribution/db";

const mockListRuns = jest.fn();
const mockListPartners = jest.fn();
jest.mock("@launchstack/pipelines/distribution/db", () => ({
    listRuns: (...args: unknown[]) => mockListRuns(...args),
    listPartners: (...args: unknown[]) => mockListPartners(...args),
}));
jest.mock("~/lib/require-workspace-context", () => ({ requireWorkspaceContext: jest.fn() }));

import type { Copy } from "~/i18n/copy";
import { wordCopy } from "~/i18n/translate";
import {
    contactEmails,
    contactPeople,
    otherRoutes,
    segmentCounts,
    toCompanyDetail,
    toCompanyRow,
    toRunDto,
} from "~/server/prospects/adapter";
import { listRunDtos } from "~/server/prospects/service";

const en = (c: Copy | null | undefined) => (c ? wordCopy(c, "en") : null);
const zh = (c: Copy | null | undefined) => (c ? wordCopy(c, "zh-CN") : null);

const org: PartnerOrgRecord = {
    id: "org-1",
    companyId: 1n,
    resolveKey: "d:globot.example",
    name: "Globot Shipping",
    domain: "globot.example",
    country: "NL",
    region: null,
    city: null,
    lat: null,
    lng: null,
    roles: [],
    categories: [],
    sizeBand: null,
    description: null,
    kgEntityId: null,
    firstSeenRunId: null,
    lastEnrichedAt: null,
    createdAt: new Date(),
    updatedAt: null,
};

const evidence: EvidenceRecord[] = [
    {
        id: 31,
        companyId: 1n,
        orgId: "org-1",
        runId: null,
        kind: "contact",
        claim: "Contact page lists the switchboard",
        sourceUrl: "https://globot.example/contact",
        quote: "Call us on +31 10 123 4567",
        confidence: 0.9,
        capturedAt: new Date(),
        provenance: null,
    },
    {
        id: 12,
        companyId: 1n,
        orgId: "org-1",
        runId: null,
        kind: "role",
        claim: "Leadership page",
        sourceUrl: "https://globot.example/about/team",
        quote: "Head of Chartering: Anna de Wit",
        confidence: 0.9,
        capturedAt: new Date(),
        provenance: null,
    },
];

type Dossier = NonNullable<RelationshipRecord["dossier"]>;

const rel = (over: Partial<Dossier>): RelationshipRecord =>
    ({
        id: "rel-1",
        companyId: 1n,
        programId: "prog-1",
        orgId: "org-1",
        kind: "customer",
        territory: { country: "NL" },
        stage: "lead",
        fitScore: 80,
        fitRationale: null,
        fitBreakdown: null,
        riskFlags: [],
        screening: null,
        dossier: {
            summary: "A Rotterdam shipping line with a chartering desk and twelve vessels.",
            roles: ["customer"],
            brandsCarried: [],
            territories: [],
            retailCoverage: [],
            certifications: [],
            decisionMakers: [],
            contactChannels: [],
            risks: [],
            sizeBand: "small",
            openQuestions: [],
            ...over,
        },
        ownerUserId: null,
        nextAction: null,
        nextActionAt: null,
        lastActivityAt: null,
        dossierDocumentId: null,
        source: "discovery",
        stageChangedAt: new Date("2026-11-20T00:00:00Z"),
        createdAt: new Date("2026-11-20T00:00:00Z"),
        updatedAt: null,
    }) as RelationshipRecord;

const globot = rel({
    contactChannels: [
        { channel: "email", value: "info@globot.example", evidenceIds: [31] },
        { channel: "phone", value: "+31 (0)10 123 4567", evidenceIds: [31] },
        { channel: "contact page", value: "https://globot.example/contact", evidenceIds: [31] },
        // The research model's own name for an address: still one email, not a route.
        { channel: "chartering desk email", value: "chartering@globot.example", evidenceIds: [12] },
        { channel: "general inbox", value: "mailto:INFO@globot.example", evidenceIds: [31] },
        { channel: "chartering desk", value: "Mon–Fri 08:00–17:00 CET", evidenceIds: [12] },
        { channel: "contact form", value: "globot.example/contact/form", evidenceIds: [31] },
        { channel: "phone", value: "+31 10 123 4567", evidenceIds: [31] },
    ],
    decisionMakers: [
        { title: "Head of Chartering", name: "Anna de Wit", evidenceIds: [12] },
        { title: "Fleet Manager", evidenceIds: [12] },
        { title: "Chief Commercial Officer", name: "  ", evidenceIds: [12] },
    ],
});

describe("people", () => {
    const people = contactPeople(globot, org, null);

    it("keeps every mailbox once, whatever research called it", () => {
        const mailboxes = people.filter(p => p.email !== null);
        expect(mailboxes.map(p => [p.id, p.email, p.emailStatus])).toEqual([
            ["rel-1:0", "info@globot.example", "generic"],
            ["rel-1:3", "chartering@globot.example", "found"],
        ]);
        expect(contactEmails(globot.dossier)).toEqual([
            "info@globot.example",
            "chartering@globot.example",
        ]);
    });

    it("adds each named decision maker as a person with no email yet", () => {
        const named = people.filter(p => p.email === null);
        expect(named).toEqual([
            expect.objectContaining({
                id: "rel-1:dm:0",
                name: "Anna de Wit",
                initials: "AD",
                title: "Head of Chartering",
                email: null,
                emailStatus: "none",
                companyId: "rel-1",
                companyName: "Globot Shipping",
            }),
        ]);
        // Ids are distinct from the mailboxes' and the same on every read.
        expect(new Set(people.map(p => p.id)).size).toBe(people.length);
        expect(contactPeople(globot, org, null).map(p => p.id)).toEqual(people.map(p => p.id));
    });

    it("counts them in a company's and a segment's people", () => {
        const row = toCompanyRow(
            { relationship: globot, org, evidenceCount: 2, stale: false },
            { latestRunId: null, excludedDomains: new Set() }
        );
        expect(row.people).toBe(3);
        expect(segmentCounts([row], 3).people).toBe(3);
    });
});

describe("other ways to reach them", () => {
    const { routes, whoDecides } = otherRoutes(globot, evidence);

    it("lists every route that is not an email, each once, with a link where there is one", () => {
        expect(routes.map(r => [r.kind, r.label, r.value, r.href])).toEqual([
            ["phone", "Phone", "+31 (0)10 123 4567", "tel:+31101234567"],
            [
                "page",
                "Contact page",
                "https://globot.example/contact",
                "https://globot.example/contact",
            ],
            ["text", "Chartering desk", "Mon–Fri 08:00–17:00 CET", null],
            [
                "page",
                "Contact form",
                "globot.example/contact/form",
                "https://globot.example/contact/form",
            ],
        ]);
        expect(routes.map(r => r.id)).toEqual([
            "rel-1:route:1",
            "rel-1:route:2",
            "rel-1:route:5",
            "rel-1:route:6",
        ]);
    });

    it("cites each route's evidence by the page's own numbering", () => {
        // Evidence is numbered in id order: 12 is 1, 31 is 2.
        expect(routes.map(r => r.cites)).toEqual([[2], [2], [1], [2]]);
        expect(whoDecides).toEqual([
            { title: "Fleet Manager", cites: [1] },
            { title: "Chief Commercial Officer", cites: [1] },
        ]);
    });

    it("words the site reader's route names, and leaves the model's own as written", () => {
        expect(routes.map(r => en(r.labelCopy))).toEqual([
            "Phone",
            "Contact page",
            null,
            "Contact form",
        ]);
        expect(routes.map(r => zh(r.labelCopy))).toEqual(["电话", "联系页面", null, "联系表单"]);
        for (const r of routes) if (r.labelCopy) expect(en(r.labelCopy)).toBe(r.label);
    });

    it("never links a value that only looks like a name or a short code", () => {
        const odd = otherRoutes(
            rel({
                contactChannels: [
                    { channel: "contact person", value: "J.Smith", evidenceIds: [12] },
                    { channel: "phone", value: "ext. 12", evidenceIds: [12] },
                    { channel: "website", value: "javascript:alert(1)", evidenceIds: [12] },
                ],
            }),
            evidence
        ).routes;
        expect(odd.map(r => [r.kind, r.href])).toEqual([
            ["text", null],
            ["text", null],
            ["text", null],
        ]);
    });

    it("is part of the company page, and empty for a company with only mailboxes", () => {
        const item: PartnerListItem = {
            relationship: globot,
            org,
            evidenceCount: 2,
            stale: false,
        };
        const detail = toCompanyDetail(item, evidence, [], false, "u1", {
            latestRunId: null,
            excludedDomains: new Set(),
        });
        expect(detail.otherRoutes).toHaveLength(4);
        expect(detail.whoDecides.map(d => d.title)).toEqual([
            "Fleet Manager",
            "Chief Commercial Officer",
        ]);
        expect(detail.people.map(p => p.emailStatus)).toEqual(["generic", "found", "none"]);
        const plain = otherRoutes(
            rel({
                contactChannels: [
                    { channel: "email", value: "sales@globot.example", evidenceIds: [31] },
                ],
            }),
            evidence
        );
        expect(plain).toEqual({ routes: [], whoDecides: [] });
    });
});

describe("a run's people", () => {
    const run = (over: Partial<RunRecord>): RunRecord => ({
        id: "run-1",
        companyId: 1n,
        programId: "prog-1",
        userId: "u1",
        status: "completed",
        options: { maxCandidates: 25, mode: "keyless" },
        plan: null,
        summary: {
            sources: [],
            mentions: 3,
            resolved: 2,
            excluded: 0,
            shortlisted: 2,
            enriched: 2,
            gateRejections: 0,
            budgetExhausted: 0,
            screened: 0,
            flagged: 0,
            published: 0,
            degraded: false,
            warnings: [],
            tokens: { input: 0, output: 0, total: 0 },
            wallMs: 1000,
        },
        candidateOrgIds: ["rel-1", "rel-2"],
        creditsUsed: 0,
        errorMessage: null,
        createdAt: new Date("2026-11-29T09:00:00Z"),
        startedAt: new Date("2026-11-29T09:00:00Z"),
        completedAt: new Date("2026-11-29T09:04:00Z"),
        ...over,
    });

    it("counts the shortlist's mailboxes and named decision makers", async () => {
        const onlyTitle = {
            ...rel({ decisionMakers: [{ title: "Owner", evidenceIds: [12] }] }),
            id: "rel-2",
        };
        const notShortlisted = { ...globot, id: "rel-9" };
        mockListRuns.mockResolvedValue([
            run({}),
            run({ id: "run-2", status: "enriching", summary: null }),
        ]);
        mockListPartners.mockResolvedValue(
            [globot, onlyTitle, notShortlisted].map(relationship => ({
                relationship,
                org,
                evidenceCount: 0,
                stale: false,
            }))
        );
        const [finished, live] = await listRunDtos(
            { companyId: 1n, userId: "u1", userPk: 1 },
            "prog-1"
        );
        expect(finished!.summary?.people).toBe(3);
        expect(live!.summary).toBeNull();
        // The shortlist is loaded by id, so a segment past any page size counts it all.
        expect(mockListPartners).toHaveBeenCalledWith(1n, {
            programId: "prog-1",
            relationshipIds: ["rel-1", "rel-2"],
            limit: 2,
        });
        expect(toRunDto(run({}), null, 7).summary?.people).toBe(7);
    });

    it("says in the run sheet how many people research found, and that a lookup is to come when none", () => {
        const found = toRunDto(run({}), null, 7).steps.find(s => s.id === "people")!;
        expect(found).toMatchObject({
            status: "done",
            detail: "7 from the companies' own pages",
            detailCopy: { key: "growth.server.runs.peopleFound" },
        });
        const none = toRunDto(run({}), null, 0).steps.find(s => s.id === "people")!;
        expect(none).toMatchObject({ status: "skipped", detail: "arrives with people lookup" });
    });
});

describe("a fax number", () => {
    it("is shown as text, not as a number to call", () => {
        const { routes } = otherRoutes(
            rel({
                contactChannels: [
                    { channel: "Fax", value: "562 908 1699", evidenceIds: [31] },
                    { channel: "Phone", value: "562 908 1688", evidenceIds: [31] },
                ],
                decisionMakers: [],
            }),
            evidence
        );
        expect(routes.map(r => [r.label, r.kind, r.href])).toEqual([
            ["Fax", "text", null],
            ["Phone", "phone", "tel:5629081688"],
        ]);
    });
});
