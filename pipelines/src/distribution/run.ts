/**
 * The distribution pipeline (design §4.1): eight stages declared with the
 * stage runner. Split into three host-callable pieces so a durable host can
 * make each candidate its own step:
 *
 *   prepareRun     profile → plan → gather → resolve   (one step)
 *   enrichCandidate agent → screen → score → report     (one step per candidate)
 *   finalizeRun    summary                              (one step)
 *
 * `runDistributionPipeline` composes them in-process for tests and
 * synchronous callers. Persistence goes through ./db; the host owns the
 * publish-to-Sources port because it needs apps/web's storage.
 */
import type { PipelineProgressEvent } from "@launchstack/tools/contract";
import { runStage, type RunStageOptions } from "@launchstack/tools/stage-runner";
import {
    getCompanyIdentity,
    buildCompanyKnowledgeContext,
    formatCompanyIdentity,
} from "@launchstack/tools/company-context";
import type { OrgMention, ResolvedOrg } from "@launchstack/tools/org-resolver";
import { normalizeOrgName, resolveOrganizations } from "@launchstack/tools/org-resolver";
import type { ComplianceScreenProvider } from "@launchstack/tools/compliance-screen";
import type { TradeDataProvider } from "@launchstack/tools/trade-data";
import type { RawSearchResult, ReadablePage } from "@launchstack/tools/web-research";
import type { AgentModelPort, ChatTokenUsage } from "@launchstack/llm";

import * as db from "./db";
import {
    runDossierAgent,
    type DossierAgentResult,
    type DossierAgentInput,
    type DossierAgentPorts,
} from "./dossier-agent";
import {
    gather,
    lookalikeSeeds,
    type DescribeCompaniesPort,
    type GatherPorts,
    type SearchCompaniesPort,
} from "./gather";
import { createShortlistLearner, type EarlierVerdict, type ShortlistLearner } from "./learn";
import { planDiscovery, type PlanInput, type SellerProfile } from "./plan";
import { fillMissingPictures } from "./pictures";
import { mapInPool } from "./pool";
import { withoutContactDetails } from "./redact";
import { makeDossierCreationKey, makeDossierFilename, renderDossierMarkdown } from "./render";
import { bestTerritoryFit, placeLabel, territoryOfListing } from "./locate";
import {
    buildRationaleInput,
    computeFit,
    deriveRiskFlags,
    FIT_NOT_CHECKED_FLAG,
    templateRationale,
} from "./score";
import {
    buyerBrief,
    judgeQuestionFor,
    companyText,
    relevanceOf,
    relevanceShare,
    type EmbedTexts,
    type FitVerdict,
    type JudgeFit,
    type Relevance,
} from "./semantic";
import { fillShortlist, researchVerdictKey, segmentKey, standingVerdict } from "./shortlist";
import {
    FINISHED_RUN_STATUSES,
    RESEARCH_TIMEOUT_MS,
    REUSE_RESEARCH_DAYS,
    researchInputKey,
} from "./types";
import type {
    DiscoveryPlan,
    FitCheckSummary,
    PartnerKind,
    ProgramRecord,
    RelationshipRecord,
    RunProgram,
    RunOptions,
    RunRecord,
    RunStatus,
    RunSummary,
    ScreeningState,
    SourceCount,
    Territory,
} from "./types";

export type DistributionStage = Exclude<RunStatus, "queued" | "completed" | "failed" | "stopped">;

const STAGE_LABELS: Record<DistributionStage, string> = {
    profiling: "Reading the seller profile",
    planning: "Planning discovery",
    gathering: "Gathering candidates",
    resolving: "Resolving organisations",
    enriching: "Researching candidates",
    screening: "Screening",
    scoring: "Scoring fit",
    reporting: "Publishing dossiers",
};

const LOG_PREFIX = "[distribution]";

export interface PublishDossierInput {
    title: string;
    filename: string;
    markdown: string;
    creationKey: string;
    /** Folder in Sources. */
    category: string;
}

/** Everything the pipeline needs from outside. `createDefaultPorts` wires production. */
export interface DistributionPorts {
    model: AgentModelPort;
    fetchPage: (url: string, signal?: AbortSignal) => Promise<ReadablePage>;
    /** General web search: discovery without a company index, and the research agent. */
    searchWeb:
        | ((
              queries: Array<{ searchQuery: string; category: string; rationale: string }>
          ) => Promise<RawSearchResult[]>)
        | null;
    /**
     * Company search (Exa's company index). When set, discovery runs every
     * planned web query through it, and lookalikes run; absent or null when
     * the search engine has no company index, and in keyless and fixture modes.
     */
    searchCompanies?: SearchCompaniesPort | null;
    /** What each seed company sells, for lookalike queries (Exa). */
    describeCompanies?: DescribeCompaniesPort | null;
    /** Geocode + place search for one city/region query; null when not configured. */
    searchPlaces:
        | ((args: { query: string; categoryIds?: string[]; territory: Territory }) => Promise<
              Array<{
                  fsqId: string;
                  name: string;
                  website?: string;
                  formattedAddress: string;
                  location: { lat: number; lng: number };
                  categories: Array<{ id: string; name: string }>;
                  /** Roles the directory's own tags establish, if any. */
                  roles?: PartnerKind[];
              }>
          >)
        | null;
    tradeData: TradeDataProvider | null;
    compliance: ComplianceScreenProvider | null;
    /** Host-owned: store the markdown and run it through document ingestion. */
    publishDossier: ((input: PublishDossierInput) => Promise<{ documentId: number }>) | null;
    /**
     * Host-owned metering; called once per completed candidate, with a
     * reference unique to the run and company. Says what the ledger did:
     * "already_charged" for a reference charged before (a repeated step),
     * "refused" when an enforced balance cannot cover it. Nothing returned
     * reads as "charged".
     */
    debitCredits:
        | ((args: {
              amount: number;
              description: string;
              referenceId: string;
          }) => Promise<void | DebitResult>)
        | null;
    /**
     * Host-owned: whether the workspace can pay for one more company now.
     * Asked before research starts, so a run that cannot be paid for stops
     * instead of researching for free. Absent: not metered.
     */
    hasCredits?: (amount: number) => Promise<boolean>;
    /**
     * Host-owned: what the ledger charged this run (its references start with
     * `<runId>:`). The run's credits are set from it when the run finishes.
     */
    creditsForRun?: (runId: string) => Promise<number>;
    /** Rationale writer; null → template rationale. */
    writeRationale: ((input: string) => Promise<string>) | null;
    creditsPerCandidate: number;
    /**
     * Discovery planner. Defaults to the structured LLM call in ./plan; the
     * fixture ports supply a deterministic plan so the whole pipeline can run
     * without a model, a key or a credit.
     */
    plan?: (
        input: PlanInput
    ) => Promise<{ plan: DiscoveryPlan; modelId?: string; playbookHash: string }>;
    /**
     * Candidate profiler. Defaults to the research agent in ./dossier-agent;
     * keyless mode supplies a page reader that needs no model. Either way
     * the result passes the same grounding gate before it is stored.
     */
    profile?: (ports: DossierAgentPorts, input: DossierAgentInput) => Promise<DossierAgentResult>;
    /**
     * Text embedder for matching companies to the segment by meaning; null or
     * absent → word overlap (the run warns).
     */
    embed?: EmbedTexts | null;
    /** Chat-model check of the closest companies; null or absent → none. */
    judgeFit?: JudgeFit | null;
    /**
     * Candidates `runDistributionPipeline` researches at once; absent → one at
     * a time. Each is a different company, so its own site's requests still
     * come one after another. A durable host schedules its own steps instead.
     */
    enrichConcurrency?: number;
}

export interface RunContext {
    runId: string;
    companyId: bigint;
    programId: string;
    onProgress?: (event: PipelineProgressEvent<DistributionStage>) => void;
    signal?: AbortSignal;
}

function stageRunner(ctx: RunContext) {
    return function stage<S, F = S>(
        options: Omit<
            RunStageOptions<S, F, DistributionStage>,
            "label" | "onProgress" | "signal" | "logPrefix"
        >
    ): Promise<S | F> {
        return runStage<S, F, DistributionStage>({
            ...options,
            label: STAGE_LABELS[options.id],
            onProgress: ctx.onProgress,
            signal: ctx.signal,
            logPrefix: LOG_PREFIX,
        });
    };
}

async function setStatus(
    ctx: RunContext,
    status: RunStatus,
    extra: Parameters<typeof db.updateRun>[2] = {}
): Promise<void> {
    await db.updateRun(ctx.runId, ctx.companyId, { status, ...extra });
}

// ─── The program a run works from ────────────────────────────────────────────

/**
 * The run and the program it works from: the segment as it was frozen when
 * the run was created, with the answers given before it, so editing the
 * segment mid-run changes nothing. Runs created before inputs were frozen
 * read the live segment.
 */
export async function programForRun(
    ctx: Pick<RunContext, "runId" | "companyId" | "programId">
): Promise<{ run: RunRecord; program: RunProgram }> {
    const [live, run] = await Promise.all([
        db.getProgram(ctx.programId, ctx.companyId),
        db.getRun(ctx.runId, ctx.companyId),
    ]);
    if (!live) throw new Error("Program not found");
    if (!run) throw new Error("Run not found");
    if (!run.input) return { run, program: live };
    return {
        run,
        program: { ...live, ...run.input.program, clarifications: run.input.clarifications },
    };
}

/** Whether a run status is one it never leaves. */
export function isFinished(status: RunStatus): boolean {
    return (FINISHED_RUN_STATUSES as readonly string[]).includes(status);
}

/** Reads the run's status now: a stop lands on the row, not in this process. */
async function runHasFinished(ctx: Pick<RunContext, "runId" | "companyId">): Promise<boolean> {
    const run = await db.getRun(ctx.runId, ctx.companyId);
    return !run || isFinished(run.status);
}

/** What `prepareRun` reports for a run that has nothing more to do. */
function finishedEarly(): PrepareRunResult {
    return {
        finished: true,
        candidateRelationshipIds: [],
        sources: [],
        mentions: 0,
        resolved: 0,
        excluded: 0,
        warnings: [],
        profile: { companyName: "", industry: "", identity: "", knowledgeContext: "" },
    };
}

// ─── prepareRun ─────────────────────────────────────────────────────────────

export interface PrepareRunResult {
    /**
     * The run was already finished (stopped, ended as stale) when preparing
     * started, or was stopped while it searched: nothing more should run.
     */
    finished?: boolean;
    candidateRelationshipIds: string[];
    sources: SourceCount[];
    mentions: number;
    resolved: number;
    excluded: number;
    warnings: string[];
    profile: SellerProfile;
    /** What the fit check of the shortlist came to; absent when there was none. */
    fitCheck?: FitCheckSummary;
}

/**
 * The verdicts earlier runs kept on the queue's companies that still answer
 * this run's question (./shortlist's standingVerdict), by resolve key. The fit
 * check is not asked about such a company again: when its turn comes, the kept
 * verdict is the answer. A company a person has decided on has none (./db's
 * listKeptVerdicts): it is asked about as before. A failure here never stops a
 * run: without them every company is asked about, as on a first run.
 */
async function standingVerdicts(args: {
    ctx: RunContext;
    /** ./shortlist's segmentKey of what this run asks the fit check. */
    verdictKey: string;
    /** Each queued company's listing as this run reads it, by resolve key. */
    textOf: ReadonlyMap<string, string>;
}): Promise<Map<string, FitVerdict>> {
    const standing = new Map<string, FitVerdict>();
    try {
        const kept = await db.listKeptVerdicts({
            companyId: args.ctx.companyId,
            programId: args.ctx.programId,
            segmentKey: args.verdictKey,
            resolveKeys: [...args.textOf.keys()],
        });
        const now = new Date();
        for (const row of kept) {
            const listing = args.textOf.get(row.resolveKey);
            const verdict = listing === undefined ? null : standingVerdict(row, listing, now);
            if (verdict) standing.set(row.resolveKey, verdict);
        }
    } catch (error) {
        console.warn(
            `${LOG_PREFIX} kept verdicts unavailable; every company is asked about:`,
            error
        );
    }
    return standing;
}

/**
 * A ranking that learns, over the queue's companies in its order: from the
 * fit check's verdicts as they arrive, and before that from what is already
 * known about the segment (./db's listFitExamples). Null when companies were
 * matched by shared words, and when nothing could be learned: no fit check to
 * come and no earlier verdict. A failure here never stops a run: earlier
 * verdicts that cannot be read are done without, and when the learner cannot
 * be built the fixed ranking takes over.
 */
async function startLearner(args: {
    ctx: RunContext;
    relevance: Relevance;
    queue: readonly ResolvedOrg[];
    scoreOf: ReadonlyMap<string, number>;
    vectorOf: ReadonlyMap<string, number[] | undefined>;
    /** ./shortlist's segmentKey of what this run asks the fit check. */
    verdictKey: string;
    /** A fit check follows: explore what is still unknown. Without one, rank by what is known. */
    fitCheck: boolean;
}): Promise<ShortlistLearner | null> {
    const { ctx, relevance, queue } = args;
    if (relevance.method !== "semantic" || queue.length === 0) return null;
    const vectors: number[][] = [];
    for (const org of queue) {
        const vector = args.vectorOf.get(org.resolveKey);
        if (!vector || vector.length === 0) return null;
        vectors.push(vector);
    }
    let earlier: EarlierVerdict[] = [];
    try {
        const examples = await db.listFitExamples({
            companyId: ctx.companyId,
            programId: ctx.programId,
            segmentKey: args.verdictKey,
        });
        if (examples.length > 0 && relevance.measure) {
            const measured = await relevance.measure(examples.map(e => e.text));
            earlier = examples.flatMap((example, i) => {
                const vector = measured.vectors[i];
                return vector
                    ? [{ vector, relevance: measured.scores[i] ?? 0, good: example.good }]
                    : [];
            });
        }
    } catch (error) {
        console.warn(
            `${LOG_PREFIX} earlier verdicts unavailable; the ranking starts fresh:`,
            error
        );
    }
    if (!args.fitCheck && earlier.length === 0) return null;
    try {
        return await createShortlistLearner({
            vectors,
            relevance: queue.map(org => args.scoreOf.get(org.resolveKey) ?? 0),
            earlier,
            settings: args.fitCheck ? undefined : { bonus: 0 },
        });
    } catch (error) {
        console.warn(`${LOG_PREFIX} the ranking could not learn; keeping the fixed order:`, error);
        return null;
    }
}

function pickKind(org: ResolvedOrg, wanted: PartnerKind[]): PartnerKind {
    for (const role of org.roles)
        if ((wanted as string[]).includes(role)) return role as PartnerKind;
    return wanted[0]!;
}

/**
 * The area a company is filed under: the one its own listing places it in.
 * When the listing names none of the run's areas, the first one in its
 * country, else the first: a place to keep it, not a claim about where it is.
 * The area gives the company its area score and is where research looks for
 * its places; the fit check after research asks about every area of the run.
 */
function pickTerritory(org: ResolvedOrg, territories: Territory[]): Territory | null {
    const placed = territoryOfListing(org, territories);
    if (placed) return placed;
    if (org.country) {
        const match = territories.find(t => t.country === org.country);
        if (match) return match;
    }
    return territories[0] ?? null;
}

export async function prepareRun(
    ctx: RunContext,
    ports: DistributionPorts
): Promise<PrepareRunResult> {
    const stage = stageRunner(ctx);
    const warnings: string[] = [];
    const { run, program } = await programForRun(ctx);
    // Finished before it was picked up (stopped, or ended as stale): nothing to prepare.
    if (isFinished(run.status)) return finishedEarly();
    const options: RunOptions = run.options;
    const territories = options.territories?.length
        ? options.territories
        : program.targetTerritories;
    const partnerKinds = options.partnerKinds?.length ? options.partnerKinds : program.partnerKinds;

    await setStatus(ctx, "profiling", { startedAt: new Date() });

    // 1. profile
    const identity = await stage({
        id: "profiling",
        policy: "required",
        run: async () => (await getCompanyIdentity({ companyId: Number(ctx.companyId) })).data,
        report: value => ({ detail: value.name }),
    });
    const knowledgeContext = await stage<string, string>({
        id: "profiling",
        policy: "degradable",
        run: () =>
            buildCompanyKnowledgeContext({
                companyId: Number(ctx.companyId),
                identity,
                prompt: `${program.offering}. Products, price band, certifications, minimum order, current distributors, importers, retailers and channel partners.`,
            }),
        fallback: {
            value: "",
            detail: "knowledge base unavailable",
            logMessage: `${LOG_PREFIX} knowledge context failed`,
        },
        report: value => ({
            detail: value ? `${value.length} chars of context` : "empty knowledge base",
            status: value ? "completed" : "skipped",
        }),
    });
    if (!knowledgeContext)
        warnings.push(
            "Seller knowledge base was empty or unavailable; fit scoring uses the program form only."
        );
    const profile: SellerProfile = {
        companyName: identity.name,
        industry: identity.industry,
        identity: formatCompanyIdentity(identity),
        knowledgeContext,
    };

    // 2. plan
    await setStatus(ctx, "planning");
    // A rerun that keeps its plan starts with it: same searches, no model call.
    const reused = run.plan;
    const { plan } = reused
        ? { plan: reused }
        : await stage({
              id: "planning",
              policy: "required",
              run: () =>
                  (ports.plan ?? planDiscovery)({
                      program,
                      profile,
                      territories,
                      partnerKinds,
                      sources: {
                          web: ports.searchWeb !== null || Boolean(ports.searchCompanies),
                          place: ports.searchPlaces !== null,
                          trade: ports.tradeData !== null,
                      },
                  }),
              report: value => ({
                  detail: `${value.plan.queries.length} queries, ${value.plan.adjacentBrands.length} adjacent brands`,
              }),
          });
    if (!reused) await db.updateRun(ctx.runId, ctx.companyId, { plan });

    // 3. gather
    await setStatus(ctx, "gathering");
    // Read once for discovery and for the resolver: company search is told
    // to leave out excluded companies, customers and the lookalike seeds.
    const exclusions = await db.listExclusions(ctx.companyId, ctx.programId, program);
    const seeds = ports.searchCompanies
        ? lookalikeSeeds(
              program.customerDomains,
              await db.listWonDomains(ctx.companyId, ctx.programId)
          )
        : [];
    const countries = [...new Set(territories.map(t => t.country))];
    const gatherPorts: GatherPorts = {
        searchWeb: ports.searchWeb
            ? queries =>
                  ports.searchWeb!(
                      queries.map(q => ({
                          searchQuery: q.query,
                          category: q.label,
                          rationale: q.rationale,
                      }))
                  )
            : null,
        searchPlaces: ports.searchPlaces
            ? query =>
                  ports.searchPlaces!({
                      query: query.query,
                      categoryIds: query.categoryIds,
                      territory: query.territory,
                  })
            : null,
        searchCompanies: ports.searchCompanies ?? null,
        describeCompanies: ports.describeCompanies ?? null,
        excludeDomains: [...exclusions.domains, ...seeds],
        lookalikes: {
            seeds,
            country: countries.length === 1 ? countries[0]! : null,
            partnerKind: partnerKinds[0]!,
        },
        tradeData: ports.tradeData,
        hsCodes: program.hsCodes,
        signal: ctx.signal,
    };
    const gathered = await stage({
        id: "gathering",
        policy: "required",
        run: async () => {
            const result = await gather(plan.queries, gatherPorts);
            const usable = result.sources.some(s => s.status === "ok" || s.status === "degraded");
            if (!usable && result.mentions.length === 0) {
                throw new Error(
                    `Every source failed or was skipped: ${result.sources.map(s => `${s.source}=${s.status}${s.detail ? ` (${s.detail})` : ""}`).join(", ")}`
                );
            }
            return result;
        },
        report: value => ({
            detail: `${value.mentions.length} mentions from ${value.sources.filter(s => s.status === "ok").length} sources`,
            data: { sources: value.sources },
        }),
    });
    for (const source of gathered.sources) {
        if (source.status === "failed" || source.status === "degraded")
            warnings.push(
                `${source.source}: ${source.status}${source.detail ? ` (${source.detail})` : ""}`
            );
    }

    // 4. resolve
    // A stop while it searched: do not resolve, judge or shortlist.
    if (await runHasFinished(ctx)) return finishedEarly();
    await setStatus(ctx, "resolving");
    const resolvedResult = await stage({
        id: "resolving",
        policy: "required",
        run: async () => {
            const sellerKey = normalizeOrgName(identity.name);
            const mentions: OrgMention[] = gathered.mentions;
            const before = resolveOrganizations(mentions).length;
            let orgs = resolveOrganizations(mentions, {
                excludeDomains: exclusions.domains,
                excludeKeys: exclusions.keys,
            });
            orgs = orgs.filter(org => normalizeOrgName(org.name) !== sellerKey);
            const excluded = before - orgs.length;

            // Gates before anyone spends a research turn on a company:
            // - where it is: out on evidence (a known country or city
            //   elsewhere); unknown stays, and is ranked below confirmed. A
            //   country named in a text is weak evidence ("beans from
            //   Ethiopia"), so with a fit check, it reads those and decides;
            // - what it is, by meaning: it must read more like the segment's
            //   buyer than like business in general (./semantic);
            // - and, with a chat model, the closest ones are asked "would this
            //   business buy this?"; a no takes a company off the list. A
            //   company an earlier run asked the same thing about is not asked
            //   again while that verdict stands: it is the answer.
            const fitOf = new Map(orgs.map(o => [o.resolveKey, bestTerritoryFit(o, territories)]));
            const isOut = (o: ResolvedOrg) => fitOf.get(o.resolveKey) === "out";
            let outOfArea = ports.judgeFit ? 0 : orgs.filter(isOut).length;
            if (!ports.judgeFit) orgs = orgs.filter(o => !isOut(o));

            const relevance = await relevanceOf(ports.embed, program, partnerKinds, orgs, profile);
            const scoreOf = new Map(orgs.map((o, i) => [o.resolveKey, relevance.scores[i] ?? 0]));
            const vectorOf = new Map(orgs.map((o, i) => [o.resolveKey, relevance.vectors?.[i]]));
            if (relevance.method === "lexical")
                warnings.push(
                    "No embedding model is configured, so companies were matched by shared words rather than by meaning."
                );
            const offTopic = orgs.filter(o => (scoreOf.get(o.resolveKey) ?? 0) <= 0).length;
            orgs = orgs.filter(o => (scoreOf.get(o.resolveKey) ?? 0) > 0);

            // Rank: confirmed inside the area first, then unknown, then named
            // elsewhere; within those the most relevant, then a wanted role
            // the text states, a real domain, and mentions.
            const wanted = new Set<string>(partnerKinds);
            const FIT_RANK = { in: 2, unknown: 1, out: 0 };
            // Relevance, until earlier verdicts say more (no fit check to ask).
            let rankScoreOf: ReadonlyMap<string, number> = scoreOf;
            const byRank = (a: ResolvedOrg, b: ResolvedOrg) => {
                const fitA = FIT_RANK[fitOf.get(a.resolveKey) ?? "unknown"];
                const fitB = FIT_RANK[fitOf.get(b.resolveKey) ?? "unknown"];
                if (fitA !== fitB) return fitB - fitA;
                const relA = rankScoreOf.get(a.resolveKey) ?? 0;
                const relB = rankScoreOf.get(b.resolveKey) ?? 0;
                if (relA !== relB) return relB - relA;
                const roleA = a.roles.some(r => wanted.has(r)) ? 1 : 0;
                const roleB = b.roles.some(r => wanted.has(r)) ? 1 : 0;
                if (roleA !== roleB) return roleB - roleA;
                const domA = a.domain ? 1 : 0;
                const domB = b.domain ? 1 : 0;
                if (domA !== domB) return domB - domA;
                return b.mentionCount - a.mentionCount;
            };

            let notBuyers = 0;
            // Companies whose turn came at the fit check, asked about or
            // answered by a kept verdict; the shortlist comes from these alone,
            // unless the check broke off: then the places it left open go to
            // the next companies down the ranking, unchecked (those named
            // outside the area stay out, as they do with no fit check at all).
            let checked: Set<string> | null = null;
            let brokeOff = false;
            let fitCheck: FitCheckSummary | undefined;
            // What this run asks the fit check: kept verdicts answer this and no other question.
            const verdictKey = segmentKey(program, options);
            // The fixed ranking, and over it a ranking that learns: from the
            // fit check's verdicts round by round, and from what earlier runs
            // and people's own decisions already said about this segment.
            const queue = [...orgs].sort(byRank);
            const textOf = new Map(queue.map(o => [o.resolveKey, companyText(o)]));
            // Companies an earlier run already has an answer on, for this very
            // question: the fit check is not asked about them a second time.
            const known: ReadonlyMap<string, FitVerdict> =
                ports.judgeFit && queue.length > 0
                    ? await standingVerdicts({ ctx, verdictKey, textOf })
                    : new Map();
            const learner = await startLearner({
                ctx,
                relevance,
                queue,
                scoreOf,
                vectorOf,
                verdictKey,
                fitCheck: Boolean(ports.judgeFit),
            });
            const startedFrom = learner?.learnedFrom ?? 0;
            if (ports.judgeFit && queue.length > 0) {
                const judgeFit = ports.judgeFit;
                const brief = buyerBrief(program, partnerKinds, profile);
                const where = territories.map(placeLabel).join("; ");
                // Down the ranking until the shortlist is full or no one is left.
                const outcome = await fillShortlist({
                    queue: queue.map(o => ({
                        id: o.resolveKey,
                        name: o.name,
                        text: textOf.get(o.resolveKey)!,
                    })),
                    wanted: options.maxCandidates,
                    judge: batch =>
                        judgeFit({
                            brief,
                            where,
                            seller: profile,
                            question: judgeQuestionFor(program),
                            candidates: batch,
                        }),
                    known,
                    learner,
                    tierOf: index => FIT_RANK[fitOf.get(queue[index]!.resolveKey) ?? "unknown"],
                });
                if (outcome.error) {
                    brokeOff = true;
                    console.warn(
                        `${LOG_PREFIX} fit check failed; keeping the ranking:`,
                        outcome.error
                    );
                }
                if (outcome.learnerQuit)
                    console.warn(
                        `${LOG_PREFIX} the ranking could not go on learning; the fixed order took over`
                    );
                // Everyone whose turn came: asked about now, or answered by a kept verdict.
                const answered = new Set(outcome.known);
                const seen = new Set([...outcome.known, ...outcome.checked]);
                const rejected = new Set<string>();
                for (const o of queue) {
                    const fresh = outcome.verdicts.get(o.resolveKey);
                    const verdict =
                        fresh ?? (answered.has(o.resolveKey) ? known.get(o.resolveKey) : undefined);
                    if (!verdict || verdict.fit) continue;
                    rejected.add(o.resolveKey);
                    console.info(
                        `${LOG_PREFIX} ${fresh ? "fit check" : "an earlier verdict"} left out ${o.name}: ${verdict.reason}`
                    );
                }
                // Kept for the next run: its ranking starts from them, and they
                // answer for these companies while they stand. Only what the fit
                // check said just now: a verdict that answered from an earlier
                // run keeps its own date, so it does not outlive its time.
                try {
                    await db.saveFitVerdicts({
                        companyId: ctx.companyId,
                        programId: ctx.programId,
                        runId: ctx.runId,
                        basis: "listing",
                        segmentKey: verdictKey,
                        verdicts: queue.flatMap(o => {
                            const verdict = outcome.verdicts.get(o.resolveKey);
                            return verdict
                                ? [
                                      {
                                          resolveKey: o.resolveKey,
                                          name: o.name,
                                          text: textOf.get(o.resolveKey)!,
                                          fit: verdict.fit,
                                          reason: verdict.reason,
                                      },
                                  ]
                                : [];
                        }),
                    });
                } catch (error) {
                    console.warn(`${LOG_PREFIX} could not keep the fit check's verdicts:`, error);
                }
                fitCheck = {
                    checked: outcome.checked.length,
                    ...(outcome.known.length > 0 ? { known: outcome.known.length } : {}),
                    rounds: outcome.rounds,
                    rejected: rejected.size,
                    learning: learner !== null && !outcome.learnerQuit,
                    startedFrom,
                    ...(brokeOff ? { incomplete: true } : {}),
                };
                notBuyers = rejected.size;
                orgs = orgs.filter(o => !rejected.has(o.resolveKey));
                if (seen.size > 0) checked = seen;
                // Kept by the fit check: the country named in the text was not
                // where they are. Named elsewhere and not read: out, as without one.
                outOfArea = orgs.filter(o => isOut(o) && !seen.has(o.resolveKey)).length;
                orgs = orgs
                    .filter(o => !isOut(o) || seen.has(o.resolveKey))
                    .map(o => (isOut(o) ? { ...o, country: null, region: null, city: null } : o));
            } else if (learner) {
                // No fit check to ask: order by what earlier verdicts taught.
                const predicted = learner.predicted();
                rankScoreOf = new Map(queue.map((o, i) => [o.resolveKey, predicted[i] ?? 0]));
            }
            if (outOfArea + offTopic + notBuyers > 0)
                warnings.push(
                    `Left out ${outOfArea} compan${outOfArea === 1 ? "y" : "ies"} outside the segment's area, ${offTopic} unrelated to what you sell${ports.judgeFit ? ` and ${notBuyers} the fit check judged would not buy it or are elsewhere` : ""}.`
                );

            const ranked = [...orgs].sort(byRank);
            const read = checked;
            // A place the check left open never goes to a company an earlier
            // run already turned away, whether or not its turn had come.
            const turnedAwayBefore = (o: ResolvedOrg) => known.get(o.resolveKey)?.fit === false;
            const shortlist = (
                brokeOff
                    ? [
                          ...ranked.filter(o => read?.has(o.resolveKey)),
                          ...ranked.filter(o => !read?.has(o.resolveKey) && !turnedAwayBefore(o)),
                      ]
                    : ranked.filter(o => !read || read.has(o.resolveKey))
            ).slice(0, options.maxCandidates);
            // Say what the list is after a check that broke off. A company named
            // outside the area that the check never read is out all the same, so
            // the list can be short of its places, and then nobody on it is unread.
            if (brokeOff)
                warnings.push(
                    !read
                        ? "The fit check could not run; nobody on the list was checked."
                        : shortlist.some(o => !read.has(o.resolveKey))
                          ? "The fit check could not finish; part of the list is ranked by meaning only."
                          : "The fit check could not finish; the list holds only the companies it read."
                );
            const saved = await db.upsertOrgs({
                companyId: ctx.companyId,
                runId: ctx.runId,
                orgs: ranked,
            });
            const byKey = new Map(saved.map(o => [o.resolveKey, o]));

            // "Do we already know them" — link KG entities for the shortlist.
            for (const org of shortlist) {
                const row = byKey.get(org.resolveKey);
                if (!row || row.kgEntityId) continue;
                const known = await db.findKnownOrgEntity(ctx.companyId, org.name);
                if (known) await db.updateOrg(row.id, ctx.companyId, { kgEntityId: known.id });
            }

            const items = shortlist
                .map(org => {
                    const row = byKey.get(org.resolveKey);
                    if (!row) return null;
                    return {
                        orgId: row.id,
                        kind: pickKind(org, partnerKinds),
                        territory: pickTerritory(org, territories),
                    };
                })
                .filter((v): v is NonNullable<typeof v> => v !== null);
            const relationships = await db.upsertCandidateRelationships({
                companyId: ctx.companyId,
                programId: ctx.programId,
                items,
            });
            // Keep one still-unengaged relationship per shortlisted organisation (never
            // re-research an engaged partner, never research the same company twice);
            // the one in the kind just picked wins over an older kind.
            const wantedKind = new Map(items.map(i => [i.orgId, i.kind]));
            const perOrg = new Map<string, (typeof relationships)[number]>();
            for (const r of relationships) {
                if (!wantedKind.has(r.orgId)) continue;
                if (r.stage !== "lead") continue;
                const current = perOrg.get(r.orgId);
                if (!current || (r.kind === wantedKind.get(r.orgId) && current.kind !== r.kind))
                    perOrg.set(r.orgId, r);
            }
            const candidateIds = [...perOrg.values()]
                .sort(
                    (a, b) =>
                        items.findIndex(i => i.orgId === a.orgId) -
                        items.findIndex(i => i.orgId === b.orgId)
                )
                .map(r => r.id);
            return {
                resolved: orgs.length,
                excluded,
                candidateIds,
                mentions: mentions.length,
                fitCheck,
            };
        },
        report: value => ({
            detail: `${value.resolved} organisations, ${value.excluded} excluded, ${value.candidateIds.length} shortlisted${value.fitCheck ? `, ${value.fitCheck.checked} checked for fit in ${value.fitCheck.rounds} round${value.fitCheck.rounds === 1 ? "" : "s"}${value.fitCheck.known ? `, ${value.fitCheck.known} known from earlier runs` : ""}` : ""}`,
        }),
    });

    await db.updateRun(ctx.runId, ctx.companyId, {
        candidateOrgIds: resolvedResult.candidateIds,
        status: "enriching",
    });
    return {
        candidateRelationshipIds: resolvedResult.candidateIds,
        sources: gathered.sources,
        mentions: resolvedResult.mentions,
        resolved: resolvedResult.resolved,
        excluded: resolvedResult.excluded,
        warnings,
        profile,
        ...(resolvedResult.fitCheck ? { fitCheck: resolvedResult.fitCheck } : {}),
    };
}

// ─── enrichCandidate ─────────────────────────────────────────────────────────

/** What the ledger did with one company's debit (see `DistributionPorts.debitCredits`). */
export type DebitResult = "charged" | "already_charged" | "refused";

export interface EnrichCandidateResult {
    relationshipId: string;
    /**
     * "skipped": the run was stopped (or ran out of credits) before or while
     * this company was researched. "failed": its research could not be done
     * (a provider error, a timeout, a step that kept failing); the run goes on.
     */
    status: "ok" | "budget_exhausted" | "gate_failed" | "skipped" | "failed";
    fitScore: number;
    evidenceCount: number;
    flagged: boolean;
    screened: boolean;
    published: boolean;
    usage: ChatTokenUsage;
    creditsDebited: number;
    /** The fit check after research gave no verdict on the company (or failed): it is not a confirmed fit. */
    fitUnchecked?: boolean;
}

/**
 * Research this segment already has for the company, when it is recent
 * enough and the run did not ask for fresh research: it stands in for the
 * agent's result, so nothing is read or charged again. The fit check and the
 * score still run against this run's input.
 */
export function reusableResearch(
    relationship: Pick<RelationshipRecord, "dossier" | "researchedAt" | "researchedFor">,
    run: Pick<RunRecord, "options"> & Partial<Pick<RunRecord, "createdAt">>,
    inputKey: string,
    now = Date.now()
): DossierAgentResult | null {
    // The segment's own research, for this same input (an edited segment or
    // different answers research again), done by the agent less than
    // REUSE_RESEARCH_DAYS ago. Reuse never renews that clock.
    if (!relationship.dossier || !relationship.researchedAt) return null;
    if (relationship.researchedFor !== inputKey) return null;
    // Researched by this very run: a step repeated after a restart (its
    // result lost before it was reported) does not research again, even in a
    // run that asked for fresh research. Its debit is retried (the step may
    // have died before it), and the ledger makes that once-only.
    if (run.createdAt && relationship.researchedAt.getTime() >= run.createdAt.getTime())
        return emptyAgentResult(
            { status: "ok", dossier: relationship.dossier, repaired: false },
            "reused"
        );
    if (run.options.freshResearch) return null;
    if (now - relationship.researchedAt.getTime() > REUSE_RESEARCH_DAYS * 24 * 60 * 60 * 1000)
        return null;
    return emptyAgentResult(
        { status: "ok", dossier: relationship.dossier, repaired: false },
        "reused"
    );
}

/** An agent result with no work behind it: reused research, or research that did not finish. */
function emptyAgentResult(outcome: DossierAgentResult["outcome"], tag: string): DossierAgentResult {
    return {
        outcome,
        evidence: [],
        fetchedUrls: [],
        turns: 0,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        playbookHash: tag,
        promptVersion: tag,
    };
}

/**
 * A company whose research could not be done at all (its step kept failing):
 * recorded as that company's result, so the run still finishes and says how
 * many could not be researched. Nothing was charged for it.
 */
export function couldNotResearch(relationshipId: string): EnrichCandidateResult {
    return skipped(relationshipId, "failed");
}

/** A company the run did not get to: stopped before or during its research. */
function skipped(
    relationshipId: string,
    status: "skipped" | "failed" = "skipped"
): EnrichCandidateResult {
    return {
        relationshipId,
        status,
        fitScore: 0,
        evidenceCount: 0,
        flagged: false,
        screened: false,
        published: false,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        creditsDebited: 0,
    };
}

export async function enrichCandidate(
    ctx: RunContext,
    ports: DistributionPorts,
    args: { relationshipId: string; profile: SellerProfile; seedUrls?: string[] }
): Promise<EnrichCandidateResult> {
    const relationship = await db.getRelationship(args.relationshipId, ctx.companyId);
    if (!relationship) throw new Error("Relationship not found");
    const [{ run, program }, org] = await Promise.all([
        programForRun(ctx),
        db.getOrg(relationship.orgId, ctx.companyId),
    ]);
    if (!org) throw new Error("Organisation not found");
    // Stopped (or ended) already: a step that outlived the cancel does nothing.
    if (isFinished(run.status) || ctx.signal?.aborted) return skipped(relationship.id);
    // The run is alive: `failStaleRuns` measures silence on this row.
    await db.touchRun(ctx.runId, ctx.companyId);
    // The areas the fit check after research is asked about, and the key its
    // verdict is kept under names the same ones: every area of this run, as
    // its look at the listings asked. Not the one a company is filed under:
    // research may place it in another of them, a listing that names none is
    // filed under the first, and a lead keeps the area an earlier run gave it.
    const askedTerritories = run.options.territories?.length
        ? run.options.territories
        : program.targetTerritories;

    const seedUrls = args.seedUrls ?? (org.domain ? [`https://${org.domain}/`] : []);
    // A company's research has its own deadline and its own failure: one
    // slow or broken site leaves that company unresearched, not the run
    // failed. Every page it reads is cut off at the deadline too.
    const deadline = AbortSignal.timeout(RESEARCH_TIMEOUT_MS);
    const researchSignal = AbortSignal.any([deadline, ...(ctx.signal ? [ctx.signal] : [])]);
    // The picture for the company's card: what its own site declares on the
    // first of its pages research reads. No extra request.
    const found: { pictures: { imageUrl: string | null; iconUrl: string | null } | null } = {
        pictures: null,
    };
    const readPage = async (url: string) => {
        const page = await ports.fetchPage(url, researchSignal);
        if (!found.pictures && (page.image || page.icon) && isOwnSite(page.finalUrl, org.domain))
            found.pictures = { imageUrl: page.image ?? null, iconUrl: page.icon ?? null };
        return page;
    };
    const research = ports.profile ?? runDossierAgent;
    const inputKey = researchInputKey(program);
    const reused = reusableResearch(relationship, run, inputKey);
    // This step already ran for this company in this run (a restart lost its
    // result): what it wrote stands; its timeline entry is not written twice.
    const repeatedStep =
        reused !== null &&
        relationship.researchedAt != null &&
        relationship.researchedAt.getTime() >= run.createdAt.getTime();
    // Metered and the next company cannot be paid for: the run ends here,
    // as "out of credits", instead of researching companies nobody pays for.
    if (
        !reused &&
        ports.debitCredits &&
        ports.hasCredits &&
        !(await ports.hasCredits(ports.creditsPerCandidate))
    ) {
        await db.endRunOutOfCredits(ctx.runId, ctx.companyId);
        return skipped(relationship.id);
    }
    let researchFailed = false;
    const agentResult: DossierAgentResult =
        reused ??
        (await research(
            {
                model: ports.model,
                fetchPage: readPage,
                searchWeb: ports.searchWeb
                    ? async q =>
                          ports.searchWeb!([
                              { searchQuery: q, category: "dossier", rationale: "agent" },
                          ])
                    : null,
                searchPlaces:
                    ports.searchPlaces && relationship.territory?.region
                        ? async q =>
                              ports.searchPlaces!({
                                  query: q,
                                  territory: relationship.territory!,
                              })
                        : null,
                tradeData: ports.tradeData,
                recordEvidence: async e =>
                    (
                        await db.insertEvidence({
                            companyId: ctx.companyId,
                            orgId: org.id,
                            runId: ctx.runId,
                            kind: e.kind,
                            claim: e.claim,
                            sourceUrl: e.sourceUrl,
                            quote: e.quote,
                            confidence: e.confidence,
                            provenance: {
                                tool: "distribution.dossier-agent",
                                promptVersion: "distribution-dossier-agent/v1",
                            },
                        })
                    ).id,
                signal: researchSignal,
            },
            {
                program,
                sellerSummary:
                    `${args.profile.companyName} (${args.profile.industry}). ${args.profile.identity}`.slice(
                        0,
                        1200
                    ),
                org,
                kind: relationship.kind,
                territory: relationship.territory,
                seedUrls,
                hsCodes: program.hsCodes,
            }
        ).catch((error: unknown): DossierAgentResult => {
            researchFailed = true;
            if (!ctx.signal?.aborted)
                console.warn(
                    `${LOG_PREFIX} research ${deadline.aborted ? "timed out" : "failed"} for ${org.name}:`,
                    error
                );
            return emptyAgentResult(
                { status: "budget_exhausted", dossier: null, reason: "turns" },
                "none"
            );
        }));
    // Stopped mid-research: record nothing for it; the run keeps what it did.
    if (ctx.signal?.aborted) return skipped(relationship.id);

    // Only what was found: an image without an icon keeps the icon already saved.
    const pictures = found.pictures;
    if (pictures?.imageUrl || pictures?.iconUrl)
        await db.updateOrg(org.id, ctx.companyId, {
            ...(pictures.imageUrl ? { imageUrl: pictures.imageUrl } : {}),
            ...(pictures.iconUrl ? { iconUrl: pictures.iconUrl } : {}),
        });

    // screen (advisory; degradable)
    let screening: ScreeningState = { status: "not_run" };
    let screened = false;
    if (ports.compliance) {
        try {
            const result = await ports.compliance.screen(
                { name: org.name, country: org.country, domain: org.domain },
                { signal: ctx.signal }
            );
            screened = true;
            screening = {
                status: result.flags.length > 0 ? "flagged" : "clear",
                provider: result.provider,
                checkedAt: result.checkedAt,
                flags: result.flags,
            };
        } catch (error) {
            console.warn(`${LOG_PREFIX} screening failed for ${org.name}:`, error);
            screening = { status: "not_run" };
        }
    }

    // score (deterministic) + rationale (model may only explain)
    const evidence = await db.listEvidenceForOrg(ctx.companyId, org.id);
    const newest = evidence.reduce<Date | null>(
        (acc, e) => (!acc || e.capturedAt > acc ? e.capturedAt : acc),
        null
    );
    // Research that failed or timed out keeps what earlier research found,
    // rather than erasing a good profile and dropping its score.
    // So does research that ran out of its own turn or token budget; only a
    // grounding rejection (the agent's dossier failed its checks) clears it.
    const dossier =
        agentResult.outcome.status === "ok"
            ? agentResult.outcome.dossier
            : agentResult.outcome.status === "gate_failed"
              ? null
              : relationship.dossier;
    // Relevance by meaning, now with what research found (summary, brands).
    let relevance: number | null = null;
    if (ports.embed) {
        const measured = await relevanceOf(
            ports.embed,
            program,
            [relationship.kind],
            [
                {
                    name: org.name,
                    categories: org.categories,
                    description: org.description,
                    extra: [
                        dossier?.summary ?? "",
                        ...(dossier?.brandsCarried.map(b => b.brand) ?? []),
                    ],
                },
            ],
            args.profile
        );
        if (measured.method === "semantic")
            relevance = relevanceShare(measured.scores[0] ?? 0, "semantic");
    }
    // The shortlist was judged on a listing; now judge what research found. A
    // company that has closed, or turns out not to buy this, must not rank on
    // its website's evidence.
    let rejectedBecause: string | null = null;
    // For a `companies` list, the check's reason for a yes ("Snap: Santa
    // Monica tech company, market value about $15B") is the best rationale.
    let matchReason: string | null = null;
    // No verdict after research (none came back, twice, or the call failed):
    // the company was not checked, so it is not a confirmed fit. It is flagged
    // on its card and counted in the run's summary.
    let fitUnchecked = false;
    let answered = false;
    if (ports.judgeFit) {
        try {
            const judgeFit = ports.judgeFit;
            const ask = () =>
                judgeFit({
                    question: judgeQuestionFor(program),
                    brief: buyerBrief(program, [relationship.kind], args.profile),
                    where: askedTerritories.map(placeLabel).join("; "),
                    seller: args.profile,
                    candidates: [
                        {
                            id: org.id,
                            name: org.name,
                            // Without email addresses and phone numbers: they say
                            // nothing about fit, and on a small company's site
                            // they are often one person's.
                            text: companyText({
                                name: withoutContactDetails(org.name),
                                description: withoutContactDetails(org.description ?? ""),
                                extra: [
                                    dossier?.summary ?? "",
                                    ...(dossier?.risks.map(r => r.risk) ?? []),
                                    ...evidence.slice(0, 20).map(e => e.claim),
                                ].map(withoutContactDetails),
                            }),
                        },
                    ],
                });
            // An answer without this company's id is asked once more.
            const verdict = (await ask()).get(org.id) ?? (await ask()).get(org.id);
            answered = verdict !== undefined;
            if (!verdict) {
                fitUnchecked = true;
                console.warn(
                    `${LOG_PREFIX} fit check after research gave no verdict on ${org.name}`
                );
            } else if (!verdict.fit) {
                rejectedBecause = verdict.reason;
                console.info(`${LOG_PREFIX} research ruled out ${org.name}: ${verdict.reason}`);
            } else if (verdict?.fit && program.intent === "companies") {
                matchReason = verdict.reason;
            }
            // What research found outranks the look at the listing: the next
            // run's ranking learns from it, under the listing's own words and
            // under the question it answers. On a run for one kind of buyer
            // that is the run's own question. On a run for several it is
            // narrower (this one kind): a yes is kept under the key this run's
            // listing verdicts are kept under, a no under the narrower
            // question's own key.
            if (verdict)
                await db
                    .saveFitVerdicts({
                        companyId: ctx.companyId,
                        programId: ctx.programId,
                        runId: ctx.runId,
                        basis: "research",
                        segmentKey: researchVerdictKey({
                            program,
                            run: run?.options,
                            kind: relationship.kind,
                            territories: askedTerritories,
                            fit: verdict.fit,
                        }),
                        verdicts: [
                            {
                                resolveKey: org.resolveKey,
                                name: org.name,
                                text: companyText({
                                    name: org.name,
                                    categories: org.categories,
                                    description: org.description,
                                }),
                                fit: verdict.fit,
                                reason: verdict.reason,
                            },
                        ],
                    })
                    .catch((error: unknown) =>
                        console.warn(
                            `${LOG_PREFIX} could not keep the verdict on ${org.name}:`,
                            error
                        )
                    );
        } catch (error) {
            // Only the asking decides: keeping a verdict that came back
            // cannot undo it (that failure is caught where it is kept).
            if (!answered) fitUnchecked = true;
            console.warn(`${LOG_PREFIX} fit check after research failed for ${org.name}:`, error);
        }
    }
    const breakdown = computeFit({
        relevance,
        rejectedBecause,
        matched: matchReason !== null,
        program,
        org,
        kind: relationship.kind,
        territory: relationship.territory,
        dossier,
        evidenceCount: evidence.length,
        newestEvidenceAt: newest,
        knownEntity: org.kgEntityId !== null,
        sellerName: args.profile.companyName,
    });
    const riskFlags = deriveRiskFlags({
        dossier,
        breakdown,
        evidenceCount: evidence.length,
        budgetExhausted: agentResult.outcome.status === "budget_exhausted",
    });
    // Not a confirmed fit: the check after research gave no verdict.
    if (fitUnchecked) riskFlags.push(FIT_NOT_CHECKED_FLAG);
    if (agentResult.outcome.status === "gate_failed")
        riskFlags.unshift("dossier failed grounding validation");
    if (screening.status === "flagged")
        riskFlags.unshift("compliance screening flagged (advisory)");
    // A company list with no model to check the match: say so, rather than
    // let an unchecked company look like one that was ruled lukewarm.
    if (program.intent === "companies" && !ports.judgeFit)
        riskFlags.unshift("match not checked: no model available");

    let rationale =
        matchReason && !breakdown.excludedBecause
            ? matchReason
            : templateRationale({ breakdown, orgName: org.name, kind: relationship.kind });
    if (ports.writeRationale && !matchReason) {
        try {
            const written = await ports.writeRationale(
                buildRationaleInput({
                    breakdown,
                    dossierSummary: dossier?.summary ?? null,
                    kind: relationship.kind,
                    territory: relationship.territory,
                    orgName: org.name,
                })
            );
            if (written.trim()) rationale = written.trim();
        } catch (error) {
            console.warn(`${LOG_PREFIX} rationale failed for ${org.name}:`, error);
        }
    }

    await db.setResearchResult(relationship.id, ctx.companyId, {
        dossier,
        fitScore: breakdown.total,
        fitRationale: rationale,
        fitBreakdown: breakdown,
        riskFlags,
        screening,
        // Only research the agent actually did restarts the reuse clock.
        researched:
            !reused && agentResult.outcome.status === "ok"
                ? { at: new Date(), for: inputKey }
                : null,
    });
    // This run's own copy: the relationship row is rescored by later runs.
    await db.recordRunResult({
        runId: ctx.runId,
        relationshipId: relationship.id,
        companyId: ctx.companyId,
        orgId: org.id,
        fitScore: breakdown.total,
        fitBreakdown: breakdown,
        rationale,
    });
    await db.updateOrg(org.id, ctx.companyId, {
        lastEnrichedAt: new Date(),
        sizeBand:
            dossier?.sizeBand && dossier.sizeBand !== "unknown" ? dossier.sizeBand : org.sizeBand,
        roles: dossier ? [...new Set([...org.roles, ...dossier.roles])] : org.roles,
    });
    if (!repeatedStep)
        await db.addEvent({
            companyId: ctx.companyId,
            relationshipId: relationship.id,
            type: "researched",
            payload: {
                runId: ctx.runId,
                status: agentResult.outcome.status,
                fitScore: breakdown.total,
                evidence: evidence.length,
                turns: agentResult.turns,
            },
            touch: true,
        });

    // report: publish the dossier as a Source (host port; a failure keeps the rows)
    let published = false;
    // Reused research was published when it was done.
    // (Unless a retried step stored it but never got to publish it.)
    // Nor is an earlier dossier kept because this research did not finish.
    const alreadyPublished = relationship.dossierDocumentId !== null;
    const nothingNew = reused !== null || agentResult.outcome.status !== "ok";
    if (ports.publishDossier && !(nothingNew && alreadyPublished)) {
        try {
            const markdown = renderDossierMarkdown({
                program,
                org,
                kind: relationship.kind,
                territory: relationship.territory,
                dossier,
                evidence,
                fit: { score: breakdown.total, rationale, breakdown },
                riskFlags,
                screening,
                generatedAt: new Date(),
                provenance: {
                    runId: ctx.runId,
                    playbookHash: agentResult.playbookHash,
                    promptVersion: agentResult.promptVersion,
                    modelId: agentResult.modelId,
                },
            });
            const { documentId } = await ports.publishDossier({
                title: `${org.name} — ${relationship.kind} dossier`,
                filename: makeDossierFilename(org),
                markdown,
                creationKey: makeDossierCreationKey(program.id, org.id, ctx.runId),
                category: `Distribution / ${program.name}`,
            });
            await db.updateRelationship(relationship.id, ctx.companyId, {
                dossierDocumentId: documentId,
            });
            published = true;
        } catch (error) {
            console.warn(`${LOG_PREFIX} publish failed for ${org.name}:`, error);
        }
    }

    // meter after the work
    let creditsDebited = 0;
    // Credits pay for research: none for reused research or research that failed.
    // A repeated step of this run did its research (only that stamps it), but
    // may have died before or during its debit: it debits again under the same
    // reference, which the ledger charges once ("already_charged" otherwise).
    if (
        ports.debitCredits &&
        (!reused || repeatedStep) &&
        !researchFailed &&
        agentResult.outcome.status !== "gate_failed"
    ) {
        try {
            const debit =
                (await ports.debitCredits({
                    amount: ports.creditsPerCandidate,
                    description: `Distribution research: ${org.name}`,
                    referenceId: `${ctx.runId}:${relationship.id}`,
                })) ?? "charged";
            if (debit === "refused") {
                // Only what the ledger accepted counts, and the run goes no
                // further: the companies still waiting are skipped.
                await db.endRunOutOfCredits(ctx.runId, ctx.companyId);
            } else {
                // Charged now, or by the first try of this step: counted once.
                if (debit === "charged")
                    await db.addRunCredits(ctx.runId, ctx.companyId, ports.creditsPerCandidate);
                creditsDebited = ports.creditsPerCandidate;
            }
        } catch (error) {
            console.warn(`${LOG_PREFIX} credit debit failed:`, error);
        }
    }

    return {
        relationshipId: relationship.id,
        // Research that threw or timed out is this company's failure, not a
        // budget the agent spent: the run says it could not be researched.
        status: researchFailed ? "failed" : agentResult.outcome.status,
        fitScore: breakdown.total,
        evidenceCount: evidence.length,
        flagged: screening.status === "flagged",
        screened,
        published,
        usage: agentResult.usage,
        creditsDebited,
        ...(fitUnchecked ? { fitUnchecked: true } : {}),
    };
}

// ─── finalizeRun ─────────────────────────────────────────────────────────────

export async function finalizeRun(
    ctx: RunContext,
    prepared: Pick<
        PrepareRunResult,
        "sources" | "mentions" | "resolved" | "excluded" | "warnings" | "candidateRelationshipIds"
    > &
        Pick<Partial<PrepareRunResult>, "fitCheck">,
    enriched: EnrichCandidateResult[],
    startedAt: Date,
    ports?: Pick<DistributionPorts, "creditsForRun">
): Promise<RunSummary> {
    const tokens = enriched.reduce(
        (acc, e) => ({
            input: acc.input + (e.usage.inputTokens ?? 0),
            output: acc.output + (e.usage.outputTokens ?? 0),
            total: acc.total + (e.usage.totalTokens ?? 0),
        }),
        { input: 0, output: 0, total: 0 }
    );
    const fitUnchecked = enriched.filter(e => e.fitUnchecked).length;
    const summary: RunSummary = {
        sources: prepared.sources,
        mentions: prepared.mentions,
        resolved: prepared.resolved,
        excluded: prepared.excluded,
        shortlisted: prepared.candidateRelationshipIds.length,
        enriched: enriched.filter(e => e.status === "ok").length,
        gateRejections: enriched.filter(e => e.status === "gate_failed").length,
        budgetExhausted: enriched.filter(e => e.status === "budget_exhausted").length,
        unresearched: enriched.filter(e => e.status === "failed").length,
        screened: enriched.filter(e => e.screened).length,
        flagged: enriched.filter(e => e.flagged).length,
        published: enriched.filter(e => e.published).length,
        ...(fitUnchecked > 0 ? { fitUncheckedAfterResearch: fitUnchecked } : {}),
        degraded:
            prepared.sources.some(s => s.status === "degraded" || s.status === "failed") ||
            prepared.warnings.length > 0 ||
            fitUnchecked > 0,
        warnings: prepared.warnings,
        tokens,
        wallMs: Date.now() - startedAt.getTime(),
        ...(prepared.fitCheck ? { fitCheck: prepared.fitCheck } : {}),
    };
    await db.updateRun(ctx.runId, ctx.companyId, {
        status: "completed",
        summary,
        errorMessage: null,
    });
    // What the run cost is what the ledger took for it.
    if (ports?.creditsForRun)
        await db.setRunCredits(ctx.runId, ctx.companyId, await ports.creditsForRun(ctx.runId));
    return summary;
}

/** A summary of nothing, for a run that was finished before it got going. */
function emptySummary(startedAt: Date): RunSummary {
    return {
        sources: [],
        mentions: 0,
        resolved: 0,
        excluded: 0,
        shortlisted: 0,
        enriched: 0,
        gateRejections: 0,
        budgetExhausted: 0,
        screened: 0,
        flagged: 0,
        published: 0,
        degraded: false,
        warnings: [],
        tokens: { input: 0, output: 0, total: 0 },
        wallMs: Date.now() - startedAt.getTime(),
    };
}

export async function failRun(
    ctx: Pick<RunContext, "runId" | "companyId">,
    message: string
): Promise<void> {
    await db.updateRun(ctx.runId, ctx.companyId, { status: "failed", errorMessage: message });
}

// ─── In-process composition ──────────────────────────────────────────────────

export async function runDistributionPipeline(
    ctx: RunContext,
    ports: DistributionPorts
): Promise<RunSummary> {
    const startedAt = new Date();
    try {
        const prepared = await prepareRun(ctx, ports);
        // Stopped before it got going: write nothing more on the row.
        if (prepared.finished) return emptySummary(startedAt);
        const enriched = await mapInPool(
            prepared.candidateRelationshipIds,
            ports.enrichConcurrency ?? 1,
            relationshipId =>
                enrichCandidate(ctx, ports, {
                    relationshipId,
                    profile: prepared.profile,
                }).catch((error: unknown) => {
                    // One company that cannot be researched is that company's
                    // result; the others still are, and the run finishes.
                    if (ctx.signal?.aborted) throw error;
                    console.warn(`${LOG_PREFIX} research failed for ${relationshipId}:`, error);
                    return couldNotResearch(relationshipId);
                }),
            () => ctx.signal?.aborted ?? false
        );
        // Stopped: keep the summary of what was done (the status stays
        // "stopped"), and read no more websites for pictures.
        if (!ctx.signal?.aborted) await fillPicturesAfterRun(ctx, ports);
        return await finalizeRun(ctx, prepared, enriched, startedAt, ports);
    } catch (error) {
        // A stop is not a failure: the row already says "stopped".
        if (!ctx.signal?.aborted)
            await failRun(ctx, error instanceof Error ? error.message : String(error));
        throw error;
    }
}

export type { RelationshipRecord, ProgramRecord };

/** Whether a page is on the organisation's own domain (or a subdomain of it). */
function isOwnSite(url: string, domain: string | null): boolean {
    if (!domain) return false;
    try {
        const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
        const own = domain.toLowerCase().replace(/^www\./, "");
        return host === own || host.endsWith(`.${own}`);
    } catch {
        return false;
    }
}

/** Sites read for pictures after a run, and how long each read may take. */
const PICTURES_AFTER_RUN = 20;
const PICTURE_READ_MS = 8_000;

/**
 * A picture for every company the run saved, not only the ones researched:
 * after enrichment, sites still without one are read for theirs. Never fails
 * the run; whatever is left is picked up by the next run or the backfill.
 */
export async function fillPicturesAfterRun(
    ctx: Pick<RunContext, "companyId" | "signal">,
    ports: Pick<DistributionPorts, "fetchPage">
): Promise<{ checked: number; found: number }> {
    try {
        // Bounded so this step can never run long enough to time out and
        // fail a run whose research all succeeded; the rest wait for the
        // next run or the backfill.
        return await fillMissingPictures(
            ctx.companyId,
            url => {
                const deadline = AbortSignal.timeout(PICTURE_READ_MS);
                return ports.fetchPage(
                    url,
                    AbortSignal.any([deadline, ...(ctx.signal ? [ctx.signal] : [])])
                );
            },
            { limit: PICTURES_AFTER_RUN }
        );
    } catch (error) {
        console.warn(`${LOG_PREFIX} filling company pictures failed:`, error);
        return { checked: 0, found: 0 };
    }
}
