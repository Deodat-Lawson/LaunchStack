/**
 * The workflows this deployment can run, beyond the scheduler's own.
 *
 * A subapp adds its workflow here — one import and one array entry — and
 * from then on both the web app (which accepts jobs for it) and the worker
 * (which runs them) know it. A job for a workflow that is not listed here is
 * refused when it is created, and fails as `workflow_not_registered` if it
 * somehow reaches a worker.
 *
 * Define the workflow itself with `defineWorkflow` in the subapp's own
 * folder under `pipelines/src/<subapp>/` (see packages/scheduler/README.md).
 */
import type { WorkflowDefinition } from "@launchstack/scheduler";

import { fitScoreWorkflow } from "~/server/accelerators/fit-workflow";

export const subappWorkflows: readonly WorkflowDefinition[] = [fitScoreWorkflow];
