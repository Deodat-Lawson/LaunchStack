/**
 * Inngest serve endpoint — moved here from apps/web/app/api/inngest
 * (ADR-003 §3): the worker is the sole executor of durable work; web only
 * sends events. The retired functions are NOT registered:
 * - process-document        → the outbox `source.version.created` handler
 * - extract-company-metadata → the `evidence.version.indexed` handler
 * - rehydrate-note-anchors   → same handler (chunks exist by then)
 */
import { serve } from "inngest/node";

import { inngest } from "~/server/inngest/client";
import { trendSearchJob } from "~/server/inngest/functions/trendSearch";
import { clientProspectorJob } from "~/server/inngest/functions/clientProspector";
import { predictiveAnalysisJob } from "~/server/inngest/functions/predictiveAnalysis";
import { reindexCompanyEmbeddingsJob } from "~/server/inngest/functions/reindexCompanyEmbeddings";
import { modifyDocument } from "~/server/inngest/functions/modifyDocument";
import { crawlWebsite } from "~/server/inngest/functions/crawlWebsite";
import { googleDriveSyncReconciler } from "~/server/inngest/functions/googleDriveSyncReconciler";
import {
    founderWeeklyReviewDispatcher,
    founderWeeklyReviewDispatchReconciler,
    founderWeeklyReviewGenerationJob,
} from "~/server/inngest/functions/founderWeeklyReview";
import {
    repoWorkspacePollReconciler,
    repoWorkspaceSyncJob,
} from "~/server/inngest/functions/repoWorkspaceSync";
import { repoExplainerJob } from "~/server/inngest/functions/repoExplainerJob";
import { distributionRunJob } from "~/server/inngest/functions/distributionRun";
import { brandPublishDueCron } from "~/server/inngest/functions/brandPublishDue";
import { brandSyncInsightsCron } from "~/server/inngest/functions/brandSyncInsights";
import { proposalsRunJob } from "~/server/inngest/functions/proposalsRun";
import { scenarioRunJob } from "~/server/inngest/functions/scenarioRun";
import {
    scenarioRunV2Job,
    scenarioRunV2Reconciler,
} from "~/server/inngest/functions/scenarioRunV2";
import { extractionRunJob } from "~/server/inngest/functions/extractionRun";
import { marketingRunJob, marketingRunReconciler } from "~/server/inngest/functions/marketingRun";
import {
    googleDriveSyncCron,
    googleDriveSyncJob,
} from "~/server/inngest/functions/googleDriveSync";
import { gmailSyncCron, gmailSyncJob } from "~/server/inngest/functions/gmailSync";
import { notionSyncCron, notionSyncJob } from "~/server/inngest/functions/notionSync";
import {
    microsoft365SyncCron,
    microsoft365SyncJob,
} from "~/server/inngest/functions/microsoft365Sync";
import { outlookSyncCron, outlookSyncJob } from "~/server/inngest/functions/outlookSync";
import { assistantConversationFollowUpJob } from "~/server/inngest/functions/assistantConversationFollowUp";
import { schedulerChildTaskJob, schedulerRunJob } from "~/server/inngest/functions/schedulerRun";
import {
    vantageHeartbeatJob,
    vantageHeartbeatScheduleJob,
    vantageTaskJob,
    vantageTaskSweepJob,
} from "~/server/vantage/v2/worker";

import { vantageDocumentDigestBackfillJob } from "~/server/vantage/document-digest-worker";
import { vantageWeeklyReviewExpiryJob } from "~/server/vantage/weekly-review-expiry-worker";

export function createInngestHandler() {
    return serve({
        client: inngest,
        functions: [
            vantageTaskJob,
            vantageTaskSweepJob,
            vantageHeartbeatJob,
            vantageHeartbeatScheduleJob,
            vantageDocumentDigestBackfillJob,
            vantageWeeklyReviewExpiryJob,
            trendSearchJob,
            clientProspectorJob,
            predictiveAnalysisJob,
            reindexCompanyEmbeddingsJob,
            modifyDocument,
            crawlWebsite,
            googleDriveSyncReconciler,
            founderWeeklyReviewDispatcher,
            founderWeeklyReviewDispatchReconciler,
            founderWeeklyReviewGenerationJob,
            repoWorkspaceSyncJob,
            repoWorkspacePollReconciler,
            repoExplainerJob,
            googleDriveSyncJob,
            googleDriveSyncCron,
            gmailSyncJob,
            gmailSyncCron,
            notionSyncJob,
            notionSyncCron,
            microsoft365SyncJob,
            microsoft365SyncCron,
            outlookSyncJob,
            outlookSyncCron,
            distributionRunJob,
            brandPublishDueCron,
            brandSyncInsightsCron,
            proposalsRunJob,
            scenarioRunJob,
            scenarioRunV2Job,
            scenarioRunV2Reconciler,
            extractionRunJob,
            marketingRunJob,
            marketingRunReconciler,
            assistantConversationFollowUpJob,
            schedulerRunJob,
            schedulerChildTaskJob,
        ],
    });
}
