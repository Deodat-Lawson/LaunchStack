import { EventSchemas, Inngest } from "inngest";
import { chatConfigMiddleware } from "./chat-config-middleware";
import type { TrendSearchEventData } from "@launchstack/pipelines/trend-search";
import type { ProspectorEventData } from "@launchstack/pipelines/client-prospector";
import type { DistributionRunEventData } from "@launchstack/pipelines/distribution/types";
import type { ProposalRunEventData } from "@launchstack/pipelines/proposals/types";
import type {
    RepoExplainerJobEventData,
    RepoWorkspaceSyncEventData,
} from "@launchstack/pipelines/repo-workspace";
import type { DocumentEdit, ReviewAction } from "@launchstack/editing";
import type { AssistantClient } from "~/server/db/schema/mcp";
import type { VantageHeartbeatReason } from "../vantage/v2/heartbeat";
import type { VantageAgentIdentity } from "../vantage/v2/heartbeat-repository";

// Retired event types (ADR-003): document/process.requested,
// company-metadata/extract.requested and notes-anchors/rehydrate.requested
// became transactional-outbox events consumed by apps/worker
// (source.version.created → … → company.state.projected). The remaining
// events here are the non-ingestion verticals; web sends them, the worker's
// Inngest endpoint executes them.

export type TrendSearchEvent = {
    name: "trend-search/run.requested";
    data: TrendSearchEventData;
};

export type ClientProspectorEvent = {
    name: "client-prospector/run.requested";
    data: ProspectorEventData;
};

export type PredictiveAnalysisEvent = {
    name: "predictive-analysis/run.requested";
    data: {
        documentId: number;
        analysisType: string;
        includeRelatedDocs: boolean;
        timeoutMs?: number;
        jobId: string;
        /** Auth id of whoever asked; their AI allowance is charged. Absent on older events. */
        userId?: string;
    };
};

export type ReindexCompanyEmbeddingsEvent = {
    name: "company/reindex-embeddings.requested";
    data: {
        companyId: number;
        pendingIndexKey: string;
        triggeredByUserId?: string;
    };
};

export type DocumentModifyEvent = {
    name: "document/modify.requested";
    data: {
        documentId: number;
        documentUrl: string;
        authorName: string;
        edits?: DocumentEdit[];
        actions?: ReviewAction[];
    };
};

export type WebsiteCrawlEvent = {
    name: "website/crawl.requested";
    data: {
        /** Starting URL to crawl */
        url: string;
        userId: string;
        companyId: string;
        category?: string;
        /** Max link-following depth (1-3) */
        maxDepth: number;
        /** Max total pages to crawl */
        maxPages: number;
        /** Unique crawl group identifier */
        crawlGroupId: string;
        /** Base request URL for storage resolution */
        requestUrl: string;
    };
};

export type RepoWorkspaceSyncEvent = {
    name: "repo-workspace/sync.requested";
    data: RepoWorkspaceSyncEventData;
};

export type RepoExplainerJobEvent = {
    name: "repo-explainer/job.requested";
    data: RepoExplainerJobEventData;
};

/** Drains the founder-weekly-review outbox. Carries no run-specific payload. */
export type FounderWeeklyReviewDispatchEvent = {
    name: "founder-weekly-review/dispatch.requested";
    data: { dispatchId?: string };
};

export type FounderWeeklyReviewGenerationEvent = {
    name: "founder-weekly-review/generation.requested";
    data: {
        runId: string;
        /** Serialized bigint — event payloads must be JSON. */
        companyId: string;
        generationJobId: string;
        generationClaimId: string;
    };
};

export type DistributionRunEvent = {
    name: "distribution/run.requested";
    data: DistributionRunEventData;
};

/** A person stopped a run: cancels its job (`cancelOn` on distribution-run). */
export type DistributionRunCancelEvent = {
    name: "distribution/run.cancel";
    data: { runId: string };
};

export type ProposalsRunEvent = {
    name: "proposals/run.requested";
    data: ProposalRunEventData;
};

export type ScenarioRunEvent = {
    name: "scenarios/run.requested";
    data: {
        runId: number;
        /** Serialized bigint — event payloads must be JSON. */
        companyId: string;
        /** Auth id of whoever started the run; their AI allowance is charged. Absent on older events. */
        userId?: string;
    };
};

/** A contract v2 scenario run to drive (the dispatch row's deterministic id is the event id). */
export type ScenarioRunV2Event = {
    name: "scenarios/run.v2.requested";
    data: {
        runId: number;
        /** Serialized bigint — event payloads must be JSON. */
        companyId: string;
        generation: number;
    };
};

export type ExtractionRunEvent = {
    name: "extraction/run.requested";
    data: {
        tableId: number;
        /** Serialized bigint — event payloads must be JSON. */
        companyId: string;
        /** Auth id of whoever made the table; the usage is counted against them. */
        userId: string;
    };
};

export type MarketingRunEvent = {
    name: "marketing/run.requested";
    data: {
        runId: string;
        /** Serialized bigint — event payloads must be JSON. */
        companyId: string;
    };
};

export type GoogleDriveSyncEvent = {
    name: "google-drive/sync.requested";
    data: {
        /** Serialized bigint — event payloads must be JSON. */
        connectionId: string;
        companyId: string;
        force?: boolean;
    };
};

export type GmailSyncEvent = {
    name: "gmail/sync.requested";
    data: {
        /** Serialized bigint — event payloads must be JSON. */
        connectionId: string;
        companyId: string;
        force?: boolean;
    };
};

export type NotionSyncEvent = {
    name: "notion/sync.requested";
    data: {
        /** Serialized bigint — event payloads must be JSON. */
        connectionId: string;
        companyId: string;
        force?: boolean;
    };
};

export type Microsoft365SyncEvent = {
    name: "microsoft-365/sync.requested";
    data: {
        /** Serialized bigint — event payloads must be JSON. */
        connectionId: string;
        companyId: string;
        force?: boolean;
    };
};

export type OutlookSyncEvent = {
    name: "outlook/sync.requested";
    data: {
        /** Serialized bigint — event payloads must be JSON. */
        connectionId: string;
        companyId: string;
        force?: boolean;
    };
};

/**
 * Write the follow-up note for one save of an assistant conversation
 * (ASSISTANT_CONVERSATIONS_EXECUTOR=worker). Ids and short values only: the
 * job reads the transcript back from the saved document, so the payload stays
 * small however long the conversation is.
 */
export type AssistantConversationFollowUpEvent = {
    name: "assistant-conversations/follow-up.requested";
    data: {
        /** `assistant_conversations.id`. */
        conversationRowId: number;
        documentId: number;
        /** Serialized bigint — event payloads must be JSON. */
        companyId: string;
        /** The saver's auth id: the note's owner, whose AI allowance the model call counts against. */
        authUserId: string;
        title: string;
        family: AssistantClient;
        /** The save's content hash; a run whose hash the row no longer has writes nothing. */
        contentHash: string;
    };
};

/**
 * A scheduler run to execute (ADR-017). Sent from the dispatch outbox; the
 * dispatch row's event id is the Inngest event id, so a retried send is one event.
 */
export type SchedulerRunEvent = {
    name: "scheduler/run.requested";
    data: {
        runId: number;
        /** Serialized bigint — event payloads must be JSON. */
        companyId: string;
        /** 0 for the first dispatch of a run, n for its n-th re-dispatch. */
        generation: number;
    };
};

/** One child task of a scheduler run. Started by the parent with `step.invoke`. */
export type SchedulerChildTaskEvent = {
    name: "scheduler/child-task.requested";
    data: {
        taskId: number;
        runId: number;
        /** Serialized bigint — event payloads must be JSON. */
        companyId: string;
    };
};

/** A scheduler run was cancelled; its functions stop where they are waiting. */
export type SchedulerRunCancelledEvent = {
    name: "scheduler/run.cancelled";
    data: {
        runId: number;
        /** Serialized bigint — event payloads must be JSON. */
        companyId: string;
    };
};

export type Events =
    | {
          name: "vantage/document-digest.source-indexed";
          data: { companyId: string; documentId?: string; versionIds?: string[] };
      }
    | { name: "vantage/task.requested"; data: { taskId: string } }
    | {
          name: "vantage/agent.heartbeat";
          data: VantageAgentIdentity & {
              key: string;
              reason: VantageHeartbeatReason;
          };
      }
    | TrendSearchEvent
    | ClientProspectorEvent
    | PredictiveAnalysisEvent
    | ReindexCompanyEmbeddingsEvent
    | DocumentModifyEvent
    | WebsiteCrawlEvent
    | FounderWeeklyReviewDispatchEvent
    | FounderWeeklyReviewGenerationEvent
    | RepoWorkspaceSyncEvent
    | RepoExplainerJobEvent
    | GoogleDriveSyncEvent
    | GmailSyncEvent
    | NotionSyncEvent
    | Microsoft365SyncEvent
    | OutlookSyncEvent
    | DistributionRunEvent
    | DistributionRunCancelEvent
    | ProposalsRunEvent
    | ScenarioRunEvent
    | ScenarioRunV2Event
    | ExtractionRunEvent
    | MarketingRunEvent
    | AssistantConversationFollowUpEvent
    | SchedulerRunEvent
    | SchedulerChildTaskEvent
    | SchedulerRunCancelledEvent;

/**
 * Create the Inngest client.
 * INNGEST_EVENT_KEY is required in all environments (validated in env.ts).
 */
function createInngestClient() {
    const eventKey = process.env.INNGEST_EVENT_KEY;

    return new Inngest({
        id: "pdr-ai",
        name: "Launchstack",
        schemas: new EventSchemas().fromUnion<Events>(),
        // Background functions call feature pipelines, which resolve chat models
        // through core directly rather than through `~/lib/models`. Nothing else
        // in a cold Inngest invocation installs that configuration.
        middleware: [chatConfigMiddleware],
        ...(eventKey && { eventKey }),
    });
}

// Inngest client — always available (key is required)
export const inngest = createInngestClient();
