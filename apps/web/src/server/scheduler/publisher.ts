/**
 * How a scheduler run reaches Inngest.
 *
 * `publish` sends the run's id under the dispatch row's event id. The id is
 * what makes a retried send harmless: Inngest starts no function for an event
 * id it has already seen, so the outbox can send again whenever it is not
 * sure the first attempt arrived. Should a copy start a function anyway, the
 * claim stops it: only one delivery can take a run from queued to running.
 */
import type { RunPublisher } from "@launchstack/scheduler";

import { inngest } from "~/server/inngest/client";

import { SCHEDULER_RUN_CANCELLED_EVENT, SCHEDULER_RUN_EVENT } from "./events";

export const inngestRunPublisher: RunPublisher = {
    async publish(message) {
        await inngest.send({
            id: message.eventId,
            name: SCHEDULER_RUN_EVENT,
            data: {
                runId: message.runId,
                companyId: message.companyId.toString(),
                generation: message.generation,
            },
        });
    },
    async cancel(run) {
        await inngest.send({
            name: SCHEDULER_RUN_CANCELLED_EVENT,
            data: { runId: run.runId, companyId: run.companyId.toString() },
        });
    },
};
