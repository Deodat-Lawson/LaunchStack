/**
 * Starting a Prospects run, the one way: a new run and a rerun both create
 * the run row with its frozen input (`RunInput`) and hand it to the executor
 * its mode calls for — the sample pipeline inline, keyless work after the
 * response, or the worker through Inngest.
 */
import { NextResponse, after } from "next/server";

import { createRun, getRun } from "@launchstack/pipelines/distribution/db";
import {
    RunOptionsSchema,
    snapshotProgram,
    type DiscoveryPlan,
    type ProgramRecord,
    type RunInput,
    type RunRecord,
} from "@launchstack/pipelines/distribution/types";
import { hasTokens } from "~/lib/credits";
import { isMeteringEnforced } from "~/server/deployment";
import { runFixtureDistribution } from "~/server/distribution/fixture-run";
import { inngest } from "~/server/inngest/client";

import { readProspectsExecutor, runKeylessProspects } from "./keyless-run";
import { workspaceHasChatModel } from "./matching";
import { pickRunMode, readRunEnvironment, type RunMode } from "./run-mode";

/** What a live run must have available before it starts. */
export const RUN_MINIMUM_CREDITS = 3_000;

/** False when credits are metered and the workspace cannot cover a live run. */
export async function canAffordRun(companyId: bigint, mode: RunMode): Promise<boolean> {
    if (mode !== "live" || !isMeteringEnforced()) return true;
    return hasTokens(companyId, RUN_MINIMUM_CREDITS);
}

/** The 402 a run that cannot be afforded answers with. */
export function insufficientCreditsResponse(message: string): NextResponse {
    return NextResponse.json(
        { error: message, code: "insufficient_credits", required: RUN_MINIMUM_CREDITS },
        { status: 402 }
    );
}

/** The mode a run gets: what was asked for, as far as this environment can serve it. */
export async function runModeFor(
    companyId: bigint,
    requested: "sample" | "live" | "keyless" | "auto"
): Promise<RunMode> {
    return pickRunMode(
        requested,
        readRunEnvironment(process.env, await workspaceHasChatModel(companyId))
    );
}

/**
 * What a rerun of `source` starts from: its frozen input and plan. A run from
 * before inputs were frozen reruns the segment as it is now and plans again,
 * since its plan was made for the segment as it was then. A sample run stays a
 * sample; any other reruns in the mode this environment can serve now.
 */
export async function rerunOf(
    source: RunRecord,
    program: ProgramRecord,
    options: { replan?: boolean }
): Promise<{ input: RunInput; plan: DiscoveryPlan | null; mode: RunMode }> {
    const frozen = source.input !== null;
    return {
        input: source.input ?? { program: snapshotProgram(program), clarifications: [] },
        plan: frozen && !options.replan ? source.plan : null,
        mode:
            source.options.mode === "fixture"
                ? "fixture"
                : await runModeFor(program.companyId, "auto"),
    };
}

export interface StartRunArgs {
    companyId: bigint;
    userId: string;
    programId: string;
    mode: RunMode;
    input: RunInput;
    /** A rerun that keeps its plan passes it; the run then skips planning. */
    plan?: DiscoveryPlan | null;
    freshResearch?: boolean;
    /** Base URL for storage resolution when publishing dossiers. */
    requestUrl: string;
}

/**
 * Creates the run and starts it. A sample run comes back finished (201); the
 * others come back queued (202) and are polled.
 */
export async function startProspectsRun(
    args: StartRunArgs
): Promise<{ run: RunRecord; status: 201 | 202 }> {
    const options = RunOptionsSchema.parse({
        mode: args.mode,
        ...(args.freshResearch ? { freshResearch: true } : {}),
    });
    const run = await createRun({
        companyId: args.companyId,
        programId: args.programId,
        userId: args.userId,
        options,
        input: args.input,
        plan: args.plan ?? null,
    });
    const job = {
        runId: run.id,
        companyId: args.companyId,
        programId: args.programId,
        userId: args.userId,
        requestUrl: args.requestUrl,
    };

    if (args.mode === "fixture") {
        try {
            await runFixtureDistribution(job);
        } catch (fixtureError) {
            console.error("[prospects] sample run failed:", fixtureError);
        }
        return { run: (await getRun(run.id, args.companyId)) ?? run, status: 201 };
    }
    if (args.mode === "keyless" && readProspectsExecutor() === "inline") {
        // Public sources take tens of seconds: answer now, work after the
        // response, and let the UI poll the run row as the stages advance.
        after(async () => {
            try {
                await runKeylessProspects(job);
            } catch (keylessError) {
                console.error("[prospects] keyless run failed:", keylessError);
            }
        });
        return { run, status: 202 };
    }
    await inngest.send({
        name: "distribution/run.requested",
        data: { ...job, companyId: args.companyId.toString(), mode: args.mode },
    });
    return { run, status: 202 };
}
