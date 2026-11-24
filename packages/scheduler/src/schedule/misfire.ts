/**
 * What the tick does with a due slot.
 *
 * Input:  a job's schedule, its due slot, the current time, the job's
 *         missed-run policy and its grace.
 * Does:   decides whether the slot runs (and which slot stands for a gap),
 *         or is recorded as skipped, and where the schedule goes next.
 * Output: one decision. Pure: no clock, no database.
 *
 * A slot found within the grace is on time and simply runs. A slot found
 * later than that is "missed" — the worker was down, the job was paused past
 * it, or a one-time job was given an instant already past — and the policy
 * applies:
 *
 * - `run_late`      the slot runs anyway; the schedule moves to the slot
 *                   after it, so a backlog drains one run per slot, in order.
 * - `catch_up_once` the most recent slot that has passed runs, once, and
 *                   stands for the earlier ones (counted in `missedSlots`).
 * - `skip`          nothing runs. One skipped entry is recorded at the due
 *                   slot for the whole missed stretch, and the schedule
 *                   resumes at the first slot that is not missed.
 */
import type { MissedRunPolicy } from "../schema";
import {
    countSlots,
    firstSlotAtOrAfter,
    lastSlotAtOrBefore,
    nextSlot,
    type Schedule,
} from "./spec";

export interface SlotDecisionInput {
    schedule: Schedule;
    /** The job's `next_run_at`: a slot, at or before `now`. */
    slot: Date;
    now: Date;
    policy: MissedRunPolicy;
    graceMs: number;
}

export type SlotDecision =
    | {
          action: "run";
          scheduledInstant: Date;
          /**
           * `catch_up` when the due slot was missed: the run starts late, or
           * (catch_up_once) stands for earlier slots that did not run, even
           * if its own slot has only just come round.
           */
          trigger: "schedule" | "catch_up";
          /** Earlier missed slots this run stands for. */
          missedSlots: number;
          nextRunAt: Date | null;
      }
    | {
          action: "skip";
          scheduledInstant: Date;
          /** Other missed slots recorded by this one entry. */
          missedSlots: number;
          nextRunAt: Date | null;
      };

export function decideSlot(input: SlotDecisionInput): SlotDecision {
    const { schedule, slot, now, policy, graceMs } = input;
    const lateBy = now.getTime() - slot.getTime();
    if (lateBy < 0) {
        throw new RangeError("decideSlot was given a slot that is not due yet");
    }

    if (lateBy <= graceMs) {
        return {
            action: "run",
            scheduledInstant: slot,
            trigger: "schedule",
            missedSlots: 0,
            nextRunAt: nextSlot(schedule, slot),
        };
    }

    switch (policy) {
        case "run_late":
            return {
                action: "run",
                scheduledInstant: slot,
                trigger: "catch_up",
                missedSlots: 0,
                nextRunAt: nextSlot(schedule, slot),
            };
        case "catch_up_once": {
            const latest = lastSlotAtOrBefore(schedule, slot, now);
            return {
                action: "run",
                scheduledInstant: latest,
                trigger: "catch_up",
                missedSlots: countSlots(schedule, slot, latest),
                nextRunAt: nextSlot(schedule, latest),
            };
        }
        case "skip": {
            // The first slot that is not missed: at or after (now - grace).
            const resumeAt = firstSlotAtOrAfter(schedule, slot, new Date(now.getTime() - graceMs));
            const missed = countSlots(schedule, slot, resumeAt ?? now, {
                inclusive: resumeAt === null,
            });
            return {
                action: "skip",
                scheduledInstant: slot,
                missedSlots: Math.max(0, missed - 1),
                nextRunAt: resumeAt,
            };
        }
    }
}
