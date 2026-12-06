/**
 * Research one candidate: the company's own site first, then the model.
 *
 * The site reader (./keyless/profile, no model) reads the homepage and the
 * pages its own links name (contact, about, team, imprint) and records what
 * they literally say: what the company calls itself, its mailboxes, its size,
 * the countries it names. The research agent (./dossier-agent) then starts
 * from those pages and facts instead of from nothing, and spends its turns on
 * what a page reader cannot establish: whether the company is the kind of
 * buyer the segment wants, why it might buy, who would decide.
 *
 * Whatever the agent comes back with, what the site said is kept: when the
 * agent runs out of budget, fails its grounding check or errors, the
 * reader's dossier stands, and when both succeed the reader's contacts,
 * certifications and countries are added to the agent's. On the 2026-11-27
 * Globot run the agent alone came back empty for two of six large companies
 * while the reader found a mailbox on almost half of all sites.
 */
import type {
    DossierAgentInput,
    DossierAgentPorts,
    DossierAgentResult,
    RecordedEvidence,
} from "./dossier-agent";
import { normalizeUrlForMatch, runDossierAgent, validateDossierGrounding } from "./dossier-agent";
import { dossierFromPages, readSite, type KeylessProfileLimits } from "./keyless/profile";
import type { Dossier } from "./types";

const LOG_PREFIX = "[distribution]";

export interface ResearchOptions {
    /** The site reader's request budget. */
    reader?: Partial<KeylessProfileLimits>;
    /** The research agent; injectable for tests. */
    agent?: typeof runDossierAgent;
}

/** The site, then the model; see the module comment. */
export async function researchSiteFirst(
    ports: DossierAgentPorts,
    input: DossierAgentInput,
    options: ResearchOptions = {}
): Promise<DossierAgentResult> {
    const site = await readSite(ports, input, options.reader);
    const reader = await dossierFromPages(ports, input, site.pages);
    const agent = options.agent ?? runDossierAgent;
    let model: DossierAgentResult;
    try {
        model = await agent(ports, {
            ...input,
            seedUrls: [...new Set([...site.pages.map(p => p.finalUrl), ...input.seedUrls])],
            prior: { pages: site.pages, evidence: reader.evidence },
        });
    } catch (error) {
        if (ports.signal?.aborted) throw error;
        console.warn(
            `${LOG_PREFIX} model research failed for ${input.org.name}; keeping what the site says:`,
            error
        );
        return withNote(reader, "Model research could not run; this is what the site says.");
    }
    return combineResearch(reader, model);
}

/** Why the model's research is not in a dossier, for its open questions. */
function modelNote(outcome: DossierAgentResult["outcome"]): string | null {
    switch (outcome.status) {
        case "budget_exhausted":
            return "Model research ran out of budget; this is what the site says.";
        case "gate_failed":
            return "Model research could not cite its sources; this is what the site says.";
        default:
            return null;
    }
}

function withNote(result: DossierAgentResult, note: string): DossierAgentResult {
    if (result.outcome.status !== "ok") return result;
    const dossier = result.outcome.dossier;
    return {
        ...result,
        outcome: {
            ...result.outcome,
            dossier: { ...dossier, openQuestions: [note, ...dossier.openQuestions].slice(0, 6) },
        },
    };
}

const key = (value: string) => value.trim().toLowerCase();

/** Items of `extra` whose key is not already in `base`, appended. */
function union<T>(base: readonly T[], extra: readonly T[], keyOf: (item: T) => string): T[] {
    const seen = new Set(base.map(item => key(keyOf(item))));
    const out = [...base];
    for (const item of extra) {
        const k = key(keyOf(item));
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(item);
    }
    return out;
}

/** The agent's dossier with the reader's contacts, certifications, countries and size added. */
export function mergeDossiers(model: Dossier, site: Dossier): Dossier {
    return {
        ...model,
        roles: [...new Set([...model.roles, ...site.roles])],
        territories: union(model.territories, site.territories, t => t.territory),
        certifications: union(model.certifications, site.certifications, c => c.certification),
        contactChannels: union(model.contactChannels, site.contactChannels, c => c.value),
        sizeBand: model.sizeBand !== "unknown" ? model.sizeBand : site.sizeBand,
    };
}

/**
 * One result from the two: the merged dossier when both have one, else the
 * one that has, else the model's failure. Evidence, pages and usage are the
 * sum of both.
 */
export function combineResearch(
    reader: DossierAgentResult,
    model: DossierAgentResult
): DossierAgentResult {
    const evidence = new Map<number, RecordedEvidence>();
    for (const e of [...reader.evidence, ...model.evidence]) evidence.set(e.id, e);
    const fetchedUrls = [...new Set([...reader.fetchedUrls, ...model.fetchedUrls])];
    const base: DossierAgentResult = {
        ...model,
        evidence: [...evidence.values()],
        fetchedUrls,
        turns: reader.turns + model.turns,
        usage: model.usage,
    };
    const siteOk = reader.outcome.status === "ok";
    if (model.outcome.status === "ok") {
        if (!siteOk) return base;
        const site = reader.outcome as Extract<DossierAgentResult["outcome"], { status: "ok" }>;
        const merged = mergeDossiers(model.outcome.dossier, site.dossier);
        // Both halves passed the gate on their own; the merge cites only their ids.
        const fetched = new Set(fetchedUrls.map(normalizeUrlForMatch));
        for (const e of evidence.values()) fetched.add(normalizeUrlForMatch(e.sourceUrl));
        const errors = validateDossierGrounding(merged, evidence, fetched);
        return errors.length === 0
            ? { ...base, outcome: { ...model.outcome, dossier: merged } }
            : base;
    }
    if (siteOk) {
        const note = modelNote(model.outcome);
        const kept: DossierAgentResult = {
            ...base,
            outcome: reader.outcome,
            modelId: reader.modelId,
            playbookHash: reader.playbookHash,
            promptVersion: reader.promptVersion,
        };
        return note ? withNote(kept, note) : kept;
    }
    return base;
}
