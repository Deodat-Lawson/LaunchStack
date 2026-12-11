/**
 * Everything the grants stages need from outside, as ports. Production
 * wiring lives in `createDefaultPorts`; tests and fixtures hand in their own.
 * Publishing an export into Sources and metering stay host concerns: the
 * web app passes those in.
 */
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { BaseMessageLike } from "@langchain/core/messages";
import type { z } from "zod";

import { invokeStructured, resolveChatModel, type ResolveChatModelOptions } from "@launchstack/llm";
import type { DocumentScope, RagSearchResult } from "@launchstack/retrieval";
import type { DbClient } from "@launchstack/store/client";
import { getCompanyIdentity, type CompanyIdentity } from "@launchstack/tools/company-context";
import {
    findGrants,
    type GrantSearchQuery,
    type GrantSearchResult,
} from "@launchstack/tools/grant-search";
import { retrieveCompanySnippets, type SnippetPolicy } from "@launchstack/tools/grounded-retrieval";
import { fetchReadable } from "@launchstack/tools/web-research";

/** One model policy per stage; a route or temperature change is an explicit edit here. */
export const PROPOSALS_MODELS = {
    plan: { route: "fast", temperature: 0.3 },
    score: { route: "fast", temperature: 0.2 },
    extract: { route: "fast", temperature: 0.1 },
    draft: { route: "default", temperature: 0.4 },
    rewrite: { route: "default", temperature: 0.3 },
    review: { route: "default", temperature: 0.2 },
    /**
     * Accelerator fit grading: temperature 0 so re-scoring the same inputs repeats its
     * grades on models that accept a temperature (some, like GPT-6 Luna, ignore it).
     */
    acceleratorScore: { route: "fast", temperature: 0 },
} as const satisfies Record<string, ResolveChatModelOptions>;

export type ProposalStage = keyof typeof PROPOSALS_MODELS;

/** Credits per stage, in the ledger's token units. */
export const PROPOSAL_CREDITS = {
    funders: 2_000,
    extract: 1_000,
    draft: 1_500,
    rewrite: 1_000,
    review: 2_000,
} as const;

export interface RetrieveArgs {
    companyId: number;
    query: string;
    policy: SnippetPolicy;
    scope: DocumentScope;
}

/** The locked finalization transaction; metering SQL must not acquire another connection. */
export type ProposalDebitExecutor = Pick<DbClient, "select" | "insert" | "update">;

export interface ProposalPorts {
    identity(companyId: number): Promise<CompanyIdentity>;
    retrieve(args: RetrieveArgs): Promise<RagSearchResult[]>;
    structured<T>(
        stage: ProposalStage,
        schema: z.ZodType<T>,
        system: string,
        user: string,
        name: string,
        options?: StructuredCallOptions
    ): Promise<{ result: T; modelId: string }>;
    searchGrants(query: GrantSearchQuery): Promise<GrantSearchResult>;
    /** A funder's page as readable text; null in hosts without egress. */
    fetchPage: ((url: string) => Promise<{ title: string | null; text: string }>) | null;
    /** Host-owned metering in the supplied transaction; null records nothing. */
    debitCredits:
        | ((
              args: { amount: number; description: string; referenceId: string },
              executor: ProposalDebitExecutor
          ) => Promise<void>)
        | null;
    now(): Date;
}

export interface StructuredCallOptions {
    /**
     * Stops waiting for the answer: the call rejects with the signal's reason
     * once it aborts. The request itself runs on until the shared model layer
     * takes a signal of its own.
     */
    signal?: AbortSignal;
}

/** `work`, abandoned (rejected with the abort reason) once `signal` aborts. */
function abandonOnAbort<T>(work: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (!signal) return work();
    if (signal.aborted) return Promise.reject(abortReason(signal));
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(abortReason(signal));
        signal.addEventListener("abort", onAbort, { once: true });
        work().then(
            value => {
                signal.removeEventListener("abort", onAbort);
                resolve(value);
            },
            (error: unknown) => {
                signal.removeEventListener("abort", onAbort);
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        );
    });
}

function abortReason(signal: AbortSignal): Error {
    const reason: unknown = signal.reason;
    if (reason instanceof Error) return reason;
    const error = new Error("The model call was abandoned: its work is no longer wanted");
    error.name = "AbortError";
    return error;
}

export interface CreateDefaultPortsOptions {
    debitCredits?: ProposalPorts["debitCredits"];
    /** Set false in hosts that must not fetch arbitrary URLs. */
    enableFetch?: boolean;
}

export function createDefaultPorts(options: CreateDefaultPortsOptions = {}): ProposalPorts {
    return {
        identity: async companyId => (await getCompanyIdentity({ companyId })).data,
        retrieve: async ({ companyId, query, policy, scope }) =>
            (
                await retrieveCompanySnippets({
                    companyId,
                    query,
                    policy,
                    scope,
                    onError: "empty",
                })
            ).results,
        structured: async (stage, schema, system, user, name, callOptions) => {
            const signal = callOptions?.signal;
            if (signal?.aborted) throw abortReason(signal);
            const resolved = resolveChatModel(PROPOSALS_MODELS[stage]);
            const messages: BaseMessageLike[] = [new SystemMessage(system), new HumanMessage(user)];
            const result = await abandonOnAbort(
                () => invokeStructured(resolved, schema, messages, { name }),
                signal
            );
            return { result, modelId: resolved.modelId };
        },
        searchGrants: query => findGrants(query),
        fetchPage:
            options.enableFetch === false
                ? null
                : async url => {
                      const page = await fetchReadable(url);
                      return { title: page.title, text: page.text };
                  },
        debitCredits: options.debitCredits ?? null,
        now: () => new Date(),
    };
}
