/**
 * Prospects' server-written text in the reader's language. Every copy the
 * adapter sends must say exactly its English field in English (API readers
 * keep that field; the screens word the copy), and read as Chinese in
 * zh-CN. Route errors are worded where the route answers.
 */
import type {
    ProgramRecord,
    RelationshipEventRecord,
    RelationshipRecord,
    RunRecord,
} from "@launchstack/pipelines/distribution/types";
import { assertTransition } from "@launchstack/pipelines/distribution/stages";

jest.mock("~/lib/require-workspace-context", () => ({
    requireWorkspaceContext: jest.fn(),
}));

import { copy, type Copy } from "~/i18n/copy";
import { wordCopy } from "~/i18n/translate";
import { handleProspectsError } from "~/app/api/prospects/_http";
import {
    allowedMoves,
    contactPeople,
    profileClaims,
    segmentFields,
    signalsFromEvents,
    sourceDetailCopy,
    sourceRows,
    toRunDto,
    toSegmentSummary,
} from "~/server/prospects/adapter";
import { ProspectsError } from "~/server/prospects/service";

const en = (c: Copy | null | undefined) => (c ? wordCopy(c, "en") : null);
const zh = (c: Copy | null | undefined) => (c ? wordCopy(c, "zh-CN") : null);

const rel = (over: Partial<RelationshipRecord> = {}): RelationshipRecord => ({
    id: "rel-1",
    companyId: 1n,
    programId: "prog-1",
    orgId: "org-1",
    kind: "distributor",
    territory: { country: "NL" },
    stage: "lead",
    fitScore: 72,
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
    stageChangedAt: new Date("2026-09-10T10:00:00Z"),
    createdAt: new Date("2026-09-10T10:00:00Z"),
    updatedAt: null,
    ...over,
});

const program: ProgramRecord = {
    id: "prog-1",
    companyId: 1n,
    name: "EU fulfilment",
    offering: "Picking robots",
    categories: ["3PL"],
    hsCodes: [],
    targetTerritories: [{ country: "NL" }, { country: "DE" }, { country: "GB" }],
    partnerKinds: ["distributor", "retailer"],
    constraints: null,
    knownPartnerDomains: ["a.test", "b.test"],
    customerDomains: ["delta.example"],
    status: "active",
    createdByUserId: "u1",
    createdAt: new Date("2026-09-01T00:00:00Z"),
    updatedAt: null,
} as unknown as ProgramRecord;

const run = (over: Partial<RunRecord>): RunRecord => ({
    id: "run-1",
    companyId: 1n,
    programId: "prog-1",
    userId: "u1",
    status: "completed",
    options: { maxCandidates: 25, mode: "keyless" },
    plan: null,
    summary: {
        sources: [
            { source: "web", queries: 4, results: 1200, status: "ok" },
            {
                source: "place",
                queries: 3,
                results: 4,
                status: "degraded",
                detail: "2 queries failed",
            },
            {
                source: "trade",
                queries: 0,
                results: 0,
                status: "skipped",
                detail: "trade data not configured",
            },
        ],
        mentions: 15,
        resolved: 6,
        excluded: 1,
        shortlisted: 6,
        enriched: 5,
        gateRejections: 1,
        budgetExhausted: 0,
        screened: 6,
        flagged: 0,
        published: 5,
        degraded: true,
        warnings: [],
        tokens: { input: 0, output: 0, total: 0 },
        wallMs: 1000,
    },
    candidateOrgIds: ["o1"],
    creditsUsed: 0,
    errorMessage: null,
    createdAt: new Date("2026-09-17T09:00:00Z"),
    startedAt: new Date("2026-09-17T09:00:00Z"),
    completedAt: new Date("2026-09-17T09:04:00Z"),
    input: null,
    endReason: null,
    ...over,
});

/** A completed run whose shortlist went through the fit check. */
const fitChecked = (
    startedFrom: number,
    over: { checked?: number; known?: number; rejected?: number; incomplete?: boolean } = {}
): RunRecord =>
    run({
        summary: {
            ...run({}).summary!,
            fitCheck: {
                checked: 34,
                rounds: 4,
                rejected: 9,
                learning: true,
                startedFrom,
                ...over,
            },
        },
    });

describe("adapter copies say their English field exactly", () => {
    it("for a run's steps, figures and caps", () => {
        for (const dto of [
            toRunDto(run({})),
            toRunDto(fitChecked(0)),
            toRunDto(fitChecked(35)),
            toRunDto(fitChecked(1)),
            toRunDto(fitChecked(0, { checked: 10, incomplete: true })),
            toRunDto(fitChecked(2, { checked: 0, incomplete: true })),
            toRunDto(fitChecked(18, { checked: 5, known: 12, rejected: 1 })),
            toRunDto(fitChecked(18, { checked: 0, known: 17, rejected: 2 })),
            toRunDto(fitChecked(18, { checked: 0, known: 12, incomplete: true })),
            toRunDto(run({ status: "enriching", summary: null }), {
                profiled: 1,
                shortlisted: 3,
            }),
            toRunDto(
                run({
                    status: "gathering",
                    summary: null,
                    options: { maxCandidates: 25, mode: "fixture" },
                })
            ),
        ]) {
            const steps = dto.steps.flatMap(s => [s, ...(s.children ?? [])]);
            for (const step of steps) {
                expect(en(step.labelCopy)).toBe(step.label);
                if (step.detailCopy) expect(en(step.detailCopy)).toBe(step.detail);
                expect(en(step.rightCopy) ?? null).toBe(step.right);
            }
            expect(en(dto.capsCopy)).toBe(dto.caps);
            for (const y of dto.summary?.sources ?? []) {
                expect(en(y.labelCopy)).toBe(y.label);
                if (y.detailCopy) expect(en(y.detailCopy)).toBe(y.detail);
            }
        }
    });

    it("for every stage move's reason", () => {
        for (const stage of [
            "lead",
            "contacted",
            "proposal",
            "negotiating",
            "won",
            "lost",
            "nurture",
        ] as const) {
            for (const hasAgreement of [true, false]) {
                for (const move of allowedMoves(rel({ stage }), hasAgreement)) {
                    expect(en(move.reasonCopy)).toBe(move.reason);
                }
            }
        }
    });

    it("for segment fields, subtitle words and sources", () => {
        for (const field of segmentFields(program)) {
            expect(en(field.labelCopy)).toBe(field.label);
            expect(field.sourcesCopy?.map(en)).toEqual(field.sources);
            if (Array.isArray(field.valueCopy))
                expect(field.valueCopy.map(en)).toEqual(field.value);
            else if (field.valueCopy) expect(en(field.valueCopy)).toBe(field.value);
        }
        const summary = toSegmentSummary(program, [], 3);
        expect(summary.words).toEqual({
            kinds: [
                copy("growth.server.segment.kind", { kind: "distributor" }),
                copy("growth.server.segment.kind", { kind: "retailer" }),
            ],
            countries: ["NL", "DE", "GB"],
        });
        // Every engine state words the same in English as the row's own text.
        for (const [web, lookalike, engine] of [
            [true, true, "Exa"],
            [true, false, "SearXNG"],
            [false, false, null],
        ] as const)
            for (const row of sourceRows(
                {
                    web,
                    lookalike,
                    engine,
                    webRequires: "SEARCH_PROVIDER",
                    lookalikeRequires: "EXA_API_KEY",
                    place: false,
                    trade: false,
                    screening: true,
                },
                null
            )) {
                expect(en(row.labelCopy)).toBe(row.label);
                expect(en(row.descriptionCopy)).toBe(row.description);
                expect(en(row.costCopy)).toBe(row.cost);
            }
    });

    it("for timeline lines, why-fit lines and people", () => {
        const events = [
            { type: "researched", payload: { fitScore: 64, evidence: 3 } },
            { type: "meeting", payload: { summary: "Intro call" } },
            { type: "reply_logged", payload: {} },
            { type: "document_shared", payload: { title: "Deck" } },
            { type: "agreement_signed", payload: {} },
            { type: "imported", payload: { stage: "won" } },
            { type: "imported", payload: {} },
        ].map(
            (e, i) =>
                ({
                    id: `e${i}`,
                    occurredAt: new Date("2026-09-12T10:00:00Z"),
                    ...e,
                }) as unknown as RelationshipEventRecord
        );
        const signals = signalsFromEvents(events);
        expect(signals).toHaveLength(6);
        for (const s of signals) {
            expect(en(s.copy)).toBe(s.text);
            expect(s.at).toBe("2026-09-12T10:00:00.000Z");
        }

        const claims = profileClaims(
            rel({
                riskFlags: ["thin evidence", "Sells a competing line"],
                screening: { status: "flagged", flags: [{ matchedName: "ACME" }] },
            } as Partial<RelationshipRecord>),
            []
        );
        expect(claims.whyFit.map(c => en(c.copy))).toEqual(claims.whyFit.map(c => c.text));
        expect(claims.whyFit.map(c => zh(c.copy))).toEqual([
            "风险：证据不足",
            "风险：Sells a competing line",
            "风险：合规筛查标记了 ACME（仅供参考）。",
        ]);

        const people = contactPeople(
            rel({
                dossier: {
                    contactChannels: [
                        { channel: "email", value: "info@example.test" },
                        { channel: "email", value: "jan@example.test" },
                    ],
                } as RelationshipRecord["dossier"],
            }),
            { id: "org-1", name: "Example BV", domain: "example.test" } as never,
            "Company excluded: Excluded from runs",
            copy("growth.server.companies.blockedExcludedFromRuns")
        );
        for (const p of people) {
            expect(en(p.nameCopy) ?? p.name).toBe(p.name);
            expect(en(p.titleCopy) ?? p.title).toBe(p.title);
            expect(en(p.sourceCopy)).toBe(p.source);
            expect(en(p.blockedReasonCopy)).toBe(p.blockedReason);
        }
        expect(zh(people[0]!.titleCopy)).toBe("共享邮箱");
    });
});

describe("in Chinese", () => {
    it("words a run's steps", () => {
        const dto = toRunDto(run({}));
        const sources = dto.steps.find(s => s.id === "sources")!;
        expect(zh(sources.labelCopy)).toBe("来源");
        expect(zh(sources.detailCopy)).toBe("已完成 1/2");
        expect(sources.children!.map(c => zh(c.labelCopy))).toEqual([
            "网页搜索",
            "OpenStreetMap",
            "贸易数据",
        ]);
        expect(zh(sources.children![0]!.rightCopy)).toBe("找到 1200 个");
        expect(zh(sources.children![1]!.detailCopy)).toBe("2 个查询失败");
        expect(zh(dto.capsCopy)).toBe("25 个候选 · 公开来源，无需密钥");
        expect(zh(dto.steps.find(s => s.id === "people")!.detailCopy)).toBe(
            "将随联系人查找功能推出"
        );
        expect(sourceDetailCopy("Exa returned 500")).toBeNull();
    });

    it("words the fit check under the shortlist", () => {
        const row = (startedFrom: number) =>
            toRunDto(fitChecked(startedFrom)).steps.find(s => s.id === "shortlist")!.children![0]!;
        expect(zh(row(0).labelCopy)).toBe("匹配度检查");
        expect(zh(row(0).detailCopy)).toBe("已读 34 家，排除 9 家");
        expect(row(0).rightCopy).toBeNull();
        expect(zh(row(35).rightCopy)).toBe("此前 35 条判断");
        // English counts one verdict as one.
        expect(en(row(35).rightCopy)).toBe("35 earlier verdicts");
        expect(en(row(1).rightCopy)).toBe("1 earlier verdict");
        expect(zh(row(1).rightCopy)).toBe("此前 1 条判断");
    });

    it("words a fit check that did not have to ask about every company", () => {
        const row = (over: Parameters<typeof fitChecked>[1]) =>
            toRunDto(fitChecked(18, over)).steps.find(s => s.id === "shortlist")!.children![0]!;
        const again = row({ checked: 5, known: 12, rejected: 1 });
        expect(en(again.detailCopy)).toBe("5 read, 12 known, 1 turned away");
        expect(zh(again.detailCopy)).toBe("已读 5 家，已知 12 家，排除 1 家");
        // No room on the row for the count of earlier verdicts as well.
        expect(again.rightCopy).toBeNull();
        const all = row({ checked: 0, known: 17, rejected: 2 });
        expect(en(all.detailCopy)).toBe("0 read, 17 known, 2 turned away");
        expect(zh(all.detailCopy)).toBe("已读 0 家，已知 17 家，排除 2 家");
        // It broke off after kept verdicts had already answered for some.
        const stopped = row({ checked: 0, known: 12, incomplete: true });
        expect(en(stopped.detailCopy)).toBe("stopped after 0 read, 12 known");
        expect(zh(stopped.detailCopy)).toBe("已读 0 家、已知 12 家后中断");
        const later = row({ checked: 10, known: 3, incomplete: true });
        expect(en(later.detailCopy)).toBe("stopped after 10 read, 3 known");
        expect(zh(later.detailCopy)).toBe("已读 10 家、已知 3 家后中断");
    });

    it("words a fit check that broke off", () => {
        const row = (checked: number) =>
            toRunDto(
                run({
                    summary: {
                        ...run({}).summary!,
                        fitCheck: {
                            checked,
                            rounds: checked > 0 ? 1 : 0,
                            rejected: 0,
                            learning: true,
                            startedFrom: 0,
                            incomplete: true,
                        },
                    },
                })
            ).steps.find(s => s.id === "shortlist")!.children![0]!;
        expect(en(row(10).detailCopy)).toBe("stopped after 10 read");
        expect(zh(row(10).detailCopy)).toBe("已读 10 家后中断");
        expect(en(row(0).detailCopy)).toBe("could not run");
        expect(zh(row(0).detailCopy)).toBe("未能运行");
    });

    it("words the lookalike source and its details", () => {
        const dto = toRunDto(
            run({
                options: { maxCandidates: 25, mode: "live" },
                summary: {
                    ...run({}).summary!,
                    sources: [
                        {
                            source: "lookalike",
                            queries: 2,
                            results: 9,
                            status: "ok",
                            detail: "from 2 customers",
                        },
                        { source: "web", queries: 4, results: 30, status: "ok" },
                    ],
                },
            })
        );
        const children = dto.steps.find(s => s.id === "sources")!.children!;
        expect(children.map(c => zh(c.labelCopy))).toEqual(["相似公司", "网页搜索"]);
        expect(zh(children[0]!.detailCopy)).toBe("来自 2 个客户");
        expect(dto.summary!.sources[0]!.sourceId).toBe("live:lookalike");

        for (const detail of [
            "needs Exa as the search engine",
            "no customers yet",
            "from 1 customer",
            "from 3 customers",
            "2 of 5 customers failed",
        ]) {
            expect(en(sourceDetailCopy(detail))).toBe(detail);
        }
        expect(zh(sourceDetailCopy("needs Exa as the search engine"))).toBe(
            "需要将搜索引擎设为 Exa"
        );
        // Runs recorded before the engine became a setting read the same way.
        expect(en(sourceDetailCopy("needs EXA_API_KEY"))).toBe("needs Exa as the search engine");
        expect(zh(sourceDetailCopy("no customers yet"))).toBe("还没有客户");
        // The free place search's "not the whole territory yet", as the pipeline writes it.
        expect(en(sourceDetailCopy("more places on the next run"))).toBe(
            "more places on the next run"
        );
        expect(zh(sourceDetailCopy("more places on the next run"))).toBe("下次运行会找到更多地点");
        expect(en(sourceDetailCopy("not every place could be listed"))).toBe(
            "not every place could be listed"
        );
        expect(zh(sourceDetailCopy("not every place could be listed"))).toBe("未能列出所有地点");
        expect(zh(sourceDetailCopy("2 of 5 customers failed"))).toBe("5 个客户中有 2 个查询失败");

        const rows = sourceRows(
            {
                web: true,
                lookalike: true,
                engine: "Exa",
                webRequires: "SEARCH_PROVIDER",
                lookalikeRequires: "EXA_API_KEY",
                place: false,
                trade: false,
                screening: false,
            },
            null
        );
        const byId = Object.fromEntries(rows.map(r => [r.id, r]));
        expect(zh(byId.web!.labelCopy)).toBe("公司搜索（Exa）");
        expect(zh(byId.lookalike!.labelCopy)).toBe("相似公司");
    });

    it("words the customers field", () => {
        const field = segmentFields(program).find(f => f.key === "seedDomains")!;
        expect(zh(field.labelCopy)).toBe("类似这些客户");
        expect(field.sourcesCopy?.map(zh)).toEqual(["来自计划 · 客户"]);
    });

    it("words why a stage move is refused", () => {
        const reasons = Object.fromEntries(
            allowedMoves(rel({ stage: "lead" }), false).map(m => [m.stage, zh(m.reasonCopy)])
        );
        expect(reasons.lead).toBe("当前阶段");
        expect(reasons.proposal).toBe("请先移至“已确认”");
        expect(reasons.qualified).toBeNull();
        expect(reasons.contacted).toBe("需要指定负责人");
        expect(reasons.lost).toBeNull();
    });
});

describe("route errors", () => {
    const zhRequest = new Request("http://localhost/api/prospects/home", {
        headers: { cookie: "ls-locale=zh-CN.1" },
    });
    const enRequest = new Request("http://localhost/api/prospects/home");

    it("words a ProspectsError and the copies in its extra fields", async () => {
        const err = new ProspectsError(
            copy("growth.server.errors.cannotMoveTo", { stage: "proposal" }),
            409,
            { reason: copy("growth.server.moves.notAStage") }
        );
        expect(err.message).toBe("Cannot move to proposal");
        const zhBody = await handleProspectsError("PATCH deal", err, zhRequest).json();
        expect(zhBody).toEqual({ error: "无法移至“提案”", reason: "此工作区暂未启用该阶段" });
        const enBody = await handleProspectsError("PATCH deal", err, enRequest).json();
        expect(enBody).toEqual({
            error: "Cannot move to proposal",
            reason: "Not a stage in this workspace yet",
        });
    });

    it("words a refused transition and its requirement", async () => {
        let refused: unknown;
        try {
            assertTransition({
                from: "lead",
                to: "contacted",
                context: { ownerUserId: null, nextAction: null, hasAgreement: false },
            });
        } catch (e) {
            refused = e;
        }
        const zhBody = await handleProspectsError("PATCH deal", refused, zhRequest).json();
        expect(zhBody).toEqual({
            error: "从“contacted”阶段起需要指定负责人（正在进入“contacted”）。",
            code: "owner_required",
            reason: "需要指定负责人",
        });
        const enBody = await handleProspectsError("PATCH deal", refused, enRequest).json();
        expect(enBody).toEqual({
            error: 'An owner is required from "contacted" onward (entering "contacted").',
            code: "owner_required",
            reason: "Needs an owner",
        });
    });
});
