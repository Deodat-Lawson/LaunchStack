import type {
    PreparedScopedEvidence,
    ScopedEvidenceRequest,
} from "@launchstack/pipelines/vantage/scoped-evidence";
import type { TopicSeed } from "./weekly-review-topic-types";
import type { SelectionDiagnostics } from "./weekly-review-internal-selection";
import type { WeeklyReviewRetrievalContext } from "@launchstack/pipelines/vantage/dynamic-retrieval-v3";
import type { WeeklyReviewInput } from "@launchstack/pipelines/vantage/weekly-review-v21";
import type { ChatUsageEvent } from "@launchstack/llm";
import type { Tx } from "~/server/workspace/db-types";

export const REVIEW_RUN_LIMIT_MS = 300_000;
export const SOURCE_SNAPSHOT_REGENERATION_REQUIRED = "source_snapshot_regeneration_required";

export type {
    WeeklyReviewFailureInput,
    WeeklyReviewFailureRecord,
    WeeklyReviewFailureStage,
    WeeklyReviewProviderAttemptInput,
    WeeklyReviewProviderOutcome,
} from "./weekly-review-failure-record";

export interface WeeklyReviewActor {
    companyId: string;
    userId: string;
    authorityEpoch?: string;
}
export type SourcePurpose =
    | "company-architecture"
    | "workspace-required"
    | "personal-star"
    | "retrieved";
export interface FrozenDependency {
    kind: "document" | "company" | "scoped-document";
    scope?: { request: ScopedEvidenceRequest; dependency: PreparedScopedEvidence["dependency"] };
    id: string;
    version: string;
    hash: string;
    purpose: SourcePurpose;
    audience?: "company" | "actor";
    headVersion?: string;
    metadataHash?: string;
    selectionCutoff?: string;
    cutoffVersion?: string;
}
export interface WeeklyReviewQuery {
    (text: string, parameters?: unknown[]): Promise<Record<string, unknown>[]>;
    executor?: Tx;
    recordAiUsage?(
        companyId: bigint,
        userId: string,
        event: ChatUsageEvent,
        options?: { reportedTotalTokens: number }
    ): Promise<void>;
}
export interface WeeklyReviewDatabase {
    transaction<T>(work: (query: WeeklyReviewQuery) => Promise<T>): Promise<T>;
}
export type AssertWeeklyReviewAuthority = (
    query: WeeklyReviewQuery,
    actor: WeeklyReviewActor,
    dependencies: FrozenDependency[],
    phase?:
        | "prepare"
        | "dispatch"
        | "activation"
        | "read"
        | "decision"
        | "recovery"
        | "exploration",
    cutoff?: string
) => Promise<void>;
export class WeeklyReviewConflict extends Error {
    constructor(
        readonly code: string,
        readonly status = 409,
        /** The run this conflict is about, when the caller can attach to it. */
        readonly runId?: string
    ) {
        super(code);
    }
}

export interface WeeklyReviewSource extends FrozenDependency {
    ref: string;
    text: string;
    audience: "company" | "actor";
    title: string;
}
export interface WeeklyReviewContext {
    actor: WeeklyReviewActor;
    week: string;
    sources: WeeklyReviewSource[];
    role: string;
    preferenceVersion: number;
    authorityEpoch: string;
    mandatoryCoverage: { required: number; included: number };
    dependencies?: FrozenDependency[];
    scopedEvidence?: PreparedScopedEvidence["dependency"][];
    inputIdentity?: { candidateId: string; asOf: string };
    selectionDiagnostics?: SelectionDiagnostics;
    retrievalContext?: WeeklyReviewRetrievalContext;
    topicSeed?: TopicSeed;
    companyBackground?: WeeklyReviewInput["companyBackground"];
    taskLedger?: WeeklyReviewInput["taskLedger"];
}
