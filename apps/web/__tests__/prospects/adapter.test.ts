/**
 * The adapter is how Prospects reads the pipeline's data. These tests pin
 * the parts a wrong mapping would silently break: that a deal's stored stage
 * is the stage it shows, which moves the stage menu offers and why the
 * others are disabled, how a run's status becomes the step list, and how a
 * dossier becomes cited claims.
 */
import type {
    EvidenceRecord,
    ProgramRecord,
    RelationshipRecord,
    RunRecord,
} from "@launchstack/pipelines/distribution/types";
import type { SearchSetupView } from "@launchstack/tools/web-research";
import {
    SALES_STAGES,
    allowedMoves,
    contactPeople,
    customerDomainOf,
    moveReason,
    parseCustomerDomains,
    profileClaims,
    segmentFields,
    searchSourceAvailability,
    sourceRows,
    toRunDto,
    viewMatches,
} from "~/server/prospects/adapter";
import type { CompanyRow } from "~/app/employer/tools/growth/prospects/api";

const rel = (over: Partial<RelationshipRecord> = {}): RelationshipRecord => ({
    id: "rel-1",
    companyId: 1n,
    programId: "prog-1",
    orgId: "org-1",
    kind: "distributor",
    territory: { country: "NL" },
    stage: "lead",
    fitScore: 72,
    fitRationale: "Strong category overlap.",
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
    stageChangedAt: new Date("2026-09-10T10:00:00Z"),
    createdAt: new Date("2026-09-10T10:00:00Z"),
    updatedAt: null,
    ...over,
});

describe("stage vocabulary", () => {
    it("stores the funnel's own stages, so there is nothing to translate", () => {
        expect(SALES_STAGES).toEqual([
            "lead",
            "qualified",
            "contacted",
            "meeting",
            "proposal",
            "negotiating",
            "won",
            "lost",
            "nurture",
        ]);
    });
});

describe("moves and reasons", () => {
    it("explains every disabled move in plain words", () => {
        const lead = rel();
        expect(moveReason(lead, false, "lead")).toBe("Current stage");
        expect(moveReason(lead, false, "qualified")).toBeNull();
        expect(moveReason(lead, false, "contacted")).toBe("Needs an owner");
        expect(moveReason(lead, false, "meeting")).toBe("Move to Qualified first");
        expect(moveReason(lead, false, "lost")).toBeNull();
        expect(moveReason(lead, false, "nurture")).toBeNull();
        const proposal = rel({ stage: "proposal", ownerUserId: "u1", nextAction: "Send" });
        expect(moveReason(proposal, false, "lead")).toBe("Move back one stage at a time");
    });

    it("Proposal is a real stage now: reachable from Meeting, with the usual gates", () => {
        const meeting = rel({ stage: "meeting", ownerUserId: "u1", nextAction: "Send proposal" });
        expect(moveReason(meeting, false, "proposal")).toBeNull();
        expect(moveReason(rel({ stage: "meeting", ownerUserId: "u1" }), false, "proposal")).toBe(
            "Needs a next step"
        );
        // Won is reached through Proposal, not straight from a meeting.
        expect(moveReason(meeting, true, "won")).toBe("Move to Proposal first");
        const proposal = rel({ stage: "proposal", ownerUserId: "u1", nextAction: "Sign" });
        expect(moveReason(proposal, true, "won")).toBeNull();
        expect(moveReason(proposal, false, "negotiating")).toBeNull();
    });

    it("lets an owned, planned deal move forward and keeps won deals won", () => {
        const owned = rel({ stage: "contacted", ownerUserId: "u1" });
        expect(moveReason(owned, false, "meeting")).toBe("Needs a next step");
        const planned = rel({ stage: "contacted", ownerUserId: "u1", nextAction: "Call" });
        expect(moveReason(planned, false, "meeting")).toBeNull();
        const negotiating = rel({ stage: "negotiating", ownerUserId: "u1", nextAction: "Sign" });
        expect(moveReason(negotiating, false, "won")).toBe(
            "Needs an agreement recorded in Distribution"
        );
        expect(moveReason(negotiating, true, "won")).toBeNull();
        // Negotiating with nobody owning it is refused.
        const unowned = rel({ stage: "proposal", nextAction: "Sign" });
        expect(moveReason(unowned, false, "negotiating")).toBe("Needs an owner");
        const won = rel({ stage: "won", ownerUserId: "u1" });
        expect(moveReason(won, true, "meeting")).toBe("Won deals stay won");
        expect(moveReason(won, true, "nurture")).toBeNull();
    });

    it("returns one entry per sales stage", () => {
        const moves = allowedMoves(rel(), false);
        expect(moves.map(m => m.stage)).toEqual([
            "lead",
            "qualified",
            "contacted",
            "meeting",
            "proposal",
            "negotiating",
            "won",
            "lost",
            "nurture",
        ]);
    });
});

describe("profiles and people", () => {
    const evidence: EvidenceRecord[] = [
        {
            id: 42,
            companyId: 1n,
            orgId: "org-1",
            runId: null,
            kind: "brands_carried",
            claim: "Carries Brand A",
            sourceUrl: "https://example.test/brands",
            quote: "We proudly stock Brand A",
            confidence: 0.9,
            capturedAt: new Date(),
            provenance: null,
        },
        {
            id: 7,
            companyId: 1n,
            orgId: "org-1",
            runId: null,
            kind: "territory",
            claim: "Delivers across the Netherlands",
            sourceUrl: "https://example.test/delivery",
            quote: null,
            confidence: 0.8,
            capturedAt: new Date(),
            provenance: null,
        },
    ];

    it("numbers evidence in id order and maps dossier citations onto it", () => {
        const withDossier = rel({
            dossier: {
                summary: "A Dutch distributor of specialty food to independent retailers.",
                roles: ["distributor"],
                brandsCarried: [{ brand: "Brand A", evidenceIds: [42] }],
                territories: [{ territory: "Netherlands", evidenceIds: [7] }],
                retailCoverage: [],
                certifications: [],
                contactChannels: [
                    { channel: "email", value: "info@example.test", evidenceIds: [7] },
                    { channel: "email", value: "jan.devries@example.test", evidenceIds: [7] },
                ],
                decisionMakers: [],
                risks: [],
                sizeBand: "small",
                openQuestions: ["Minimum order quantity."],
            },
        });
        const claims = profileClaims(withDossier, evidence);
        expect(claims.evidence.map(e => e.n)).toEqual([1, 2]);
        expect(claims.evidence[0]!.url).toBe("https://example.test/delivery");
        expect(claims.about[1]).toEqual({
            text: "Carries Brand A.",
            cites: [2],
            copy: { key: "growth.server.claims.carries", values: { list: "Brand A" } },
        });
        expect(claims.about[2]).toEqual({
            text: "Active in Netherlands.",
            cites: [1],
            copy: { key: "growth.server.claims.activeIn", values: { list: "Netherlands" } },
        });
        expect(claims.openQuestions).toEqual(["Minimum order quantity."]);

        const people = contactPeople(
            withDossier,
            {
                id: "org-1",
                companyId: 1n,
                resolveKey: "d:example.test",
                name: "Example BV",
                domain: "example.test",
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
            },
            null
        );
        expect(people.map(p => p.emailStatus)).toEqual(["generic", "found"]);
        expect(people[1]!.name).toBe("jan devries");
    });
});

describe("runs", () => {
    const run = (over: Partial<RunRecord>): RunRecord => ({
        id: "run-1",
        companyId: 1n,
        programId: "prog-1",
        userId: "u1",
        status: "gathering",
        options: { maxCandidates: 25, mode: "live" },
        plan: null,
        summary: null,
        candidateOrgIds: null,
        creditsUsed: 0,
        errorMessage: null,
        createdAt: new Date("2026-09-17T09:00:00Z"),
        startedAt: new Date("2026-09-17T09:00:00Z"),
        completedAt: null,
        input: null,
        endReason: null,
        ...over,
    });

    it("maps a live run's status onto the step list", () => {
        const dto = toRunDto(run({ status: "enriching" }));
        expect(dto.status).toBe("running");
        const by = Object.fromEntries(dto.steps.map(s => [s.id, s.status]));
        expect(by.sources).toBe("done");
        expect(by.shortlist).toBe("done");
        expect(by.profiles).toBe("running");
        expect(by.people).toBe("skipped");
    });

    it("shows the shortlist and profiling progress while a run is still enriching", () => {
        const dto = toRunDto(run({ status: "enriching", candidateOrgIds: ["o1", "o2", "o3"] }), {
            profiled: 1,
            shortlisted: 3,
        });
        const detail = Object.fromEntries(dto.steps.map(s => [s.id, s.detail]));
        expect(detail.shortlist).toBe("3 companies");
        expect(detail.profiles).toBe("1 of 3");
        expect(dto.summary).toBeNull();
        const early = toRunDto(run({ status: "gathering" }));
        expect(early.steps.find(s => s.id === "profiles")!.detail).toBe("0 of 25");
    });

    it("turns a completed run's source counts into yield rows", () => {
        const dto = toRunDto(
            run({
                status: "completed",
                completedAt: new Date("2026-09-17T09:04:12Z"),
                creditsUsed: 8,
                options: { maxCandidates: 25, mode: "fixture" },
                summary: {
                    sources: [
                        { source: "web", queries: 4, results: 12, status: "ok" },
                        {
                            source: "place",
                            queries: 0,
                            results: 0,
                            status: "skipped",
                            detail: "not configured",
                        },
                        { source: "trade", queries: 1, results: 3, status: "ok" },
                    ],
                    mentions: 15,
                    resolved: 6,
                    excluded: 1,
                    shortlisted: 6,
                    enriched: 6,
                    gateRejections: 0,
                    budgetExhausted: 0,
                    screened: 6,
                    flagged: 1,
                    published: 6,
                    degraded: false,
                    warnings: [],
                    tokens: { input: 0, output: 0, total: 0 },
                    wallMs: 252_000,
                },
            })
        );
        expect(dto.status).toBe("completed");
        expect(dto.caps).toContain("sample data");
        expect(dto.summary?.found).toBe(15);
        expect(dto.summary?.durationMs).toBe(252_000);
        expect(dto.summary?.sources.map(s => [s.label, s.found, s.status])).toEqual([
            ["Sample web search", 12, "ok"],
            ["Sample places", 0, "skipped"],
            ["Sample trade data", 3, "ok"],
        ]);
        expect(dto.summary?.sources[0]!.sourceId).toBe("fixture:web");
        const sources = dto.steps.find(s => s.id === "sources")!;
        expect(sources.children!.map(c => c.status)).toEqual(["done", "skipped", "done"]);
    });

    /** A completed run's summary, before any fit check is counted in it. */
    const summary = {
        sources: [{ source: "web" as const, queries: 4, results: 60, status: "ok" as const }],
        mentions: 60,
        resolved: 51,
        excluded: 0,
        shortlisted: 25,
        enriched: 25,
        gateRejections: 0,
        budgetExhausted: 0,
        screened: 0,
        flagged: 0,
        published: 0,
        degraded: false,
        warnings: [],
        tokens: { input: 0, output: 0, total: 0 },
    };

    it("says under the shortlist what the fit check read and what the ranking already knew", () => {
        const shortlist = (fitCheck?: {
            checked: number;
            rounds: number;
            rejected: number;
            learning: boolean;
            startedFrom: number;
            incomplete?: boolean;
        }) =>
            toRunDto(
                run({
                    status: "completed",
                    summary: { ...summary, ...(fitCheck ? { fitCheck } : {}) },
                })
            ).steps.find(s => s.id === "shortlist")!;

        // A run without a fit check, and every run from before it was counted: no row.
        expect(shortlist().children).toBeUndefined();

        const first = shortlist({
            checked: 34,
            rounds: 4,
            rejected: 9,
            learning: true,
            startedFrom: 0,
        }).children!;
        expect(first.map(c => [c.id, c.label, c.detail, c.right, c.status])).toEqual([
            ["fit-check", "Fit check", "34 read, 9 turned away", null, "done"],
        ]);
        expect(first[0]!.detailCopy).toEqual({
            key: "growth.server.runs.fitRead",
            values: { checked: "34", rejected: "9" },
        });

        const later = shortlist({
            checked: 30,
            rounds: 3,
            rejected: 5,
            learning: true,
            startedFrom: 35,
        }).children![0]!;
        expect(later.right).toBe("35 earlier verdicts");
        // A number, so the catalogue can say "1 earlier verdict".
        expect(later.rightCopy).toEqual({
            key: "growth.server.runs.fitStartedFrom",
            values: { count: 35 },
        });
        const one = shortlist({
            checked: 30,
            rounds: 3,
            rejected: 5,
            learning: true,
            startedFrom: 1,
        }).children![0]!;
        expect(one.right).toBe("1 earlier verdict");
    });

    it("says how many companies an earlier run's verdict answered for", () => {
        const row = (fitCheck: {
            checked: number;
            known?: number;
            rounds: number;
            rejected: number;
            learning: boolean;
            startedFrom: number;
            incomplete?: boolean;
        }) =>
            toRunDto(run({ status: "completed", summary: { ...summary, fitCheck } })).steps.find(
                s => s.id === "shortlist"
            )!.children![0]!;

        // A later run of the same segment: five read, twelve not asked about again.
        const again = row({
            checked: 5,
            known: 12,
            rounds: 1,
            rejected: 1,
            learning: true,
            startedFrom: 18,
        });
        // The row has no room for the note on the right as well: with "known"
        // in it, the count of earlier verdicts is left out.
        expect([again.detail, again.right, again.status]).toEqual([
            "5 read, 12 known, 1 turned away",
            null,
            "done",
        ]);
        expect(again.detailCopy).toEqual({
            key: "growth.server.runs.fitReadKnown",
            values: { checked: "5", known: "12", rejected: "1" },
        });
        expect(again.rightCopy).toBeNull();

        // Every company that came up was known: nothing was read, and it is no failure.
        const all = row({
            checked: 0,
            known: 17,
            rounds: 0,
            rejected: 2,
            learning: true,
            startedFrom: 18,
        });
        expect([all.detail, all.status]).toEqual(["0 read, 17 known, 2 turned away", "done"]);

        // Nothing known: the row reads as it does on a first run.
        const none = row({
            checked: 17,
            known: 0,
            rounds: 2,
            rejected: 1,
            learning: true,
            startedFrom: 0,
        });
        expect(none.detail).toBe("17 read, 1 turned away");
        expect(none.detailCopy).toEqual({
            key: "growth.server.runs.fitRead",
            values: { checked: "17", rejected: "1" },
        });
        // And a later run that met nobody it knew still says what its ranking started from.
        const allNew = row({
            checked: 30,
            known: 0,
            rounds: 3,
            rejected: 5,
            learning: true,
            startedFrom: 35,
        });
        expect([allNew.detail, allNew.right]).toEqual([
            "30 read, 5 turned away",
            "35 earlier verdicts",
        ]);

        // The model failed on its first call, after twelve verdicts had answered.
        const stopped = row({
            checked: 0,
            known: 12,
            rounds: 0,
            rejected: 3,
            learning: true,
            startedFrom: 18,
            incomplete: true,
        });
        expect([stopped.detail, stopped.right, stopped.status]).toEqual([
            "stopped after 0 read, 12 known",
            null,
            "failed",
        ]);
        expect(stopped.detailCopy).toEqual({
            key: "growth.server.runs.fitStoppedKnown",
            values: { checked: "0", known: "12" },
        });
    });

    it("shows a fit check that broke off as failed, with what it got through", () => {
        const row = (checked: number, rejected: number) =>
            toRunDto(
                run({
                    status: "completed",
                    summary: {
                        ...summary,
                        fitCheck: {
                            checked,
                            rounds: checked > 0 ? 1 : 0,
                            rejected,
                            learning: true,
                            startedFrom: 0,
                            incomplete: true,
                        },
                    },
                })
            ).steps.find(s => s.id === "shortlist")!.children![0]!;

        // The model failed on its second round: ten were read.
        const stopped = row(10, 8);
        expect([stopped.label, stopped.detail, stopped.status]).toEqual([
            "Fit check",
            "stopped after 10 read",
            "failed",
        ]);
        expect(stopped.detailCopy).toEqual({
            key: "growth.server.runs.fitStopped",
            values: { checked: "10" },
        });

        // It failed at once: no tick over "0 read, 0 turned away".
        const never = row(0, 0);
        expect([never.detail, never.status]).toEqual(["could not run", "failed"]);
        expect(never.detailCopy).toEqual({ key: "growth.server.runs.fitNotRun" });
    });

    it("says under Profiles how many companies research's fit check gave no verdict on", () => {
        const profiles = (fitUncheckedAfterResearch?: number) =>
            toRunDto(
                run({
                    status: "completed",
                    summary: {
                        ...summary,
                        ...(fitUncheckedAfterResearch ? { fitUncheckedAfterResearch } : {}),
                    },
                })
            ).steps.find(s => s.id === "profiles")!;

        // Every company checked, and every run from before it was counted: no row.
        expect(profiles().children).toBeUndefined();

        const [row] = profiles(2).children!;
        expect([row!.id, row!.label, row!.detail, row!.status]).toEqual([
            "fit-after-research",
            "Fit check after research",
            "2 not checked",
            "failed",
        ]);
        expect(row!.labelCopy).toEqual({ key: "growth.server.runs.steps.fitAfterResearch" });
        expect(row!.detailCopy).toEqual({
            key: "growth.server.runs.fitUnchecked",
            values: { count: "2" },
        });
    });

    it("lists every source, lookalikes included, before a run has a summary", () => {
        const dto = toRunDto(
            run({ status: "gathering", options: { maxCandidates: 25, mode: "live" } })
        );
        const sources = dto.steps.find(s => s.id === "sources")!;
        expect(sources.children!.map(c => [c.id, c.label])).toEqual([
            ["web", "Web search"],
            ["place", "Places"],
            ["trade", "Trade data"],
            ["lookalike", "Lookalikes"],
        ]);
    });
});

describe("customers like these", () => {
    it("normalises a typed website to its bare domain", () => {
        expect(customerDomainOf("https://www.Delta-Logistics.nl/over-ons?x=1")).toBe(
            "delta-logistics.nl"
        );
        expect(customerDomainOf("pickpoint.co.uk")).toBe("pickpoint.co.uk");
        expect(customerDomainOf("shop.acme.com")).toBe("acme.com");
        for (const bad of ["Acme Inc", "acme", "localhost", "10.0.0.1", "acme.c", "-acme.com"])
            expect(customerDomainOf(bad)).toBeNull();
    });

    it("splits, de-duplicates and caps the list, and names what is not a website", () => {
        expect(
            parseCustomerDomains(["https://delta.example/", "pickpoint.example, www.delta.example"])
        ).toEqual({ domains: ["delta.example", "pickpoint.example"], invalid: [], tooMany: false });
        expect(parseCustomerDomains(["delta.example", "not a site"]).invalid).toEqual([
            "not",
            "a",
            "site",
        ]);
        const many = Array.from({ length: 26 }, (_, i) => `customer-${i}.example`);
        expect(parseCustomerDomains(many).tooMany).toBe(true);
        expect(parseCustomerDomains(many.slice(0, 25)).tooMany).toBe(false);
    });

    it("is an editable field on the segment, after where", () => {
        const program = {
            name: "NL fulfilment",
            offering: "Picking robots",
            categories: [],
            hsCodes: [],
            targetTerritories: [{ country: "NL" }],
            partnerKinds: ["distributor"],
            constraints: null,
            knownPartnerDomains: [],
            customerDomains: ["delta.example"],
        } as unknown as ProgramRecord;
        const fields = segmentFields(program);
        const keys = fields.map(f => f.key);
        expect(keys.indexOf("seedDomains")).toBe(keys.indexOf("geographies") + 1);
        expect(fields.find(f => f.key === "seedDomains")).toMatchObject({
            label: "Customers like these",
            value: ["delta.example"],
            editable: true,
        });
        const empty = segmentFields({ ...program, customerDomains: [] });
        expect(empty.find(f => f.key === "seedDomains")).toMatchObject({ value: [], sources: [] });
    });
});

describe("source rows", () => {
    const off = { place: false, trade: false, screening: false };
    const rowsFor = (
        web: boolean,
        lookalike: boolean,
        engine: string | null,
        webRequires = "SEARCH_PROVIDER",
        lookalikeRequires = "EXA_API_KEY"
    ) =>
        Object.fromEntries(
            sourceRows(
                { web, lookalike, engine, webRequires, lookalikeRequires, ...off },
                null
            ).map(r => [r.id, r])
        );

    it("names the web source by the server's engine, a company index only on Exa", () => {
        const exa = rowsFor(true, true, "Exa");
        expect(exa.web).toMatchObject({
            label: "Company search (Exa)",
            enabled: true,
            labelCopy: {
                key: "growth.server.sources.rows.web.label",
                values: { engine: "Exa" },
            },
        });
        expect(exa.lookalike!.enabled && exa.lookalike!.available).toBe(true);

        const searxng = rowsFor(true, false, "SearXNG", "SEARCH_PROVIDER", "SEARCH_PROVIDER=exa");
        expect(searxng.web).toMatchObject({
            label: "Web search (SearXNG)",
            enabled: true,
            available: true,
            labelCopy: {
                key: "growth.server.sources.rows.webSearch.label",
                values: { engine: "SearXNG" },
            },
        });
        expect(searxng.web!.description).toContain("need Exa as the search engine");
        expect(searxng.lookalike).toMatchObject({
            enabled: false,
            available: false,
            requires: "SEARCH_PROVIDER=exa",
        });
    });

    it("says which setting turns each source on when web search is off", () => {
        const none = rowsFor(false, false, null);
        expect(none.web).toMatchObject({
            label: "Web search",
            enabled: false,
            available: false,
            requires: "SEARCH_PROVIDER",
            labelCopy: { key: "growth.server.sources.rows.webOff.label" },
        });
        expect(none.web!.labelCopy).not.toHaveProperty("values.engine");
        expect(none.lookalike).toMatchObject({ enabled: false, requires: "EXA_API_KEY" });

        // SEARCH_PROVIDER names Brave, whose key is missing: the row asks for that key.
        const brave = rowsFor(false, false, null, "BRAVE_SEARCH_API_KEY", "SEARCH_PROVIDER=exa");
        expect(brave.web).toMatchObject({ enabled: false, requires: "BRAVE_SEARCH_API_KEY" });
        expect(brave.lookalike).toMatchObject({ requires: "SEARCH_PROVIDER=exa" });
    });
});

describe("searchSourceAvailability", () => {
    const view = (over: Partial<SearchSetupView>): SearchSetupView => ({
        provider: null,
        label: null,
        source: null,
        requested: null,
        problem: null,
        credential: null,
        capabilities: { web: false, news: false, companies: false },
        providers: [],
        ...over,
    });
    const on = { web: true, news: true };
    const engines = (exaConfigured: boolean): SearchSetupView["providers"] =>
        (["exa", "serper", "brave", "tavily", "searchapi", "searxng"] as const).map(id => ({
            id,
            label: id,
            credential: `${id.toUpperCase()}_KEY`,
            configured: id === "exa" ? exaConfigured : id === "searxng",
            companies: id === "exa",
        }));

    it.each<[string, Partial<SearchSetupView>, ReturnType<typeof searchSourceAvailability>]>([
        [
            "Exa picked automatically",
            {
                provider: "exa",
                label: "Exa",
                source: "auto",
                credential: "EXA_API_KEY",
                capabilities: { ...on, companies: true },
            },
            {
                web: true,
                lookalike: true,
                engine: "Exa",
                webRequires: "SEARCH_PROVIDER",
                lookalikeRequires: "EXA_API_KEY",
            },
        ],
        [
            "SearXNG named, with an Exa key on the server",
            {
                provider: "searxng",
                label: "SearXNG",
                source: "setting",
                requested: "searxng",
                capabilities: { ...on, companies: false },
                providers: engines(true),
            },
            {
                web: true,
                lookalike: false,
                engine: "SearXNG",
                webRequires: "SEARCH_PROVIDER",
                lookalikeRequires: "SEARCH_PROVIDER=exa",
            },
        ],
        [
            "SearXNG named, and no Exa key either",
            {
                provider: "searxng",
                label: "SearXNG",
                source: "setting",
                requested: "searxng",
                capabilities: { ...on, companies: false },
                providers: engines(false),
            },
            {
                web: true,
                lookalike: false,
                engine: "SearXNG",
                webRequires: "SEARCH_PROVIDER",
                lookalikeRequires: "SEARCH_PROVIDER=exa + EXA_API_KEY",
            },
        ],
        [
            "SearXNG picked automatically (an Exa key would take over)",
            {
                provider: "searxng",
                label: "SearXNG",
                source: "auto",
                capabilities: { ...on, companies: false },
            },
            {
                web: true,
                lookalike: false,
                engine: "SearXNG",
                webRequires: "SEARCH_PROVIDER",
                lookalikeRequires: "EXA_API_KEY",
            },
        ],
        [
            "Brave named without its key",
            {
                label: "Brave Search",
                source: "setting",
                requested: "brave",
                problem: "missing-credentials",
                credential: "BRAVE_SEARCH_API_KEY",
                providers: engines(true),
            },
            {
                web: false,
                lookalike: false,
                engine: null,
                webRequires: "BRAVE_SEARCH_API_KEY",
                lookalikeRequires: "SEARCH_PROVIDER=exa",
            },
        ],
        [
            "Exa named without its key",
            {
                label: "Exa",
                source: "setting",
                requested: "exa",
                problem: "missing-credentials",
                credential: "EXA_API_KEY",
            },
            {
                web: false,
                lookalike: false,
                engine: null,
                webRequires: "EXA_API_KEY",
                lookalikeRequires: "EXA_API_KEY",
            },
        ],
        [
            "a name that isn't an engine",
            {
                source: "setting",
                requested: "bing",
                problem: "unknown-provider",
                providers: engines(true),
            },
            {
                web: false,
                lookalike: false,
                engine: null,
                webRequires: "SEARCH_PROVIDER=exa|serper|brave|tavily|searchapi|searxng",
                lookalikeRequires: "SEARCH_PROVIDER=exa",
            },
        ],
        [
            "nothing configured",
            {},
            {
                web: false,
                lookalike: false,
                engine: null,
                webRequires: "SEARCH_PROVIDER",
                lookalikeRequires: "EXA_API_KEY",
            },
        ],
    ])("%s", (_label, setup, expected) => {
        expect(searchSourceAvailability(view(setup))).toEqual(expected);
    });
});

describe("views", () => {
    const row = (over: Partial<CompanyRow>): CompanyRow => ({
        id: "r",
        name: "X",
        domain: null,
        hq: "NL",
        country: "NL",
        sizeBand: null,
        archetype: "distributor",
        why: "",
        fit: 50,
        fitThreshold: 70,
        stage: "lead",
        staleDays: null,
        people: 0,
        lastActivityAt: null,
        foundVia: [],
        isNew: false,
        excluded: false,
        excludedReason: null,
        ...over,
    });
    it("partitions rows the way the toggle group promises", () => {
        expect(viewMatches(row({}), "all")).toBe(true);
        expect(viewMatches(row({ excluded: true }), "all")).toBe(false);
        expect(viewMatches(row({ excluded: true }), "excluded")).toBe(true);
        expect(viewMatches(row({ fit: 80 }), "highfit")).toBe(true);
        expect(viewMatches(row({ stage: "contacted" }), "uncontacted")).toBe(false);
        expect(viewMatches(row({ isNew: true }), "new")).toBe(true);
    });
});
