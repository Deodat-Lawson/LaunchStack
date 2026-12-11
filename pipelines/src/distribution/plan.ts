/**
 * Stage 2 — plan. One structured LLM call with the planning playbook turns
 * the seller profile + program into a discovery plan: adjacent brands to map
 * and the queries to run per source. The plan is data; a run can be
 * re-executed from it.
 */
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { invokeStructured, resolveChatModel } from "@launchstack/llm";

import { z } from "zod";

import { countriesMentioned } from "./keyless/geo";
import { loadPlaybook } from "./skills";
import type {
    DiscoveryPlan,
    PartnerKind,
    PlannedSourceQuery,
    ProgramRecord,
    Territory,
} from "./types";
import {
    CUSTOMER_KIND,
    DiscoveryPlanSchema,
    PlannedSourceQuerySchema,
    isWorldwide,
    looksForCustomers,
} from "./types";

export const PLAN_PROMPT_VERSION = "distribution-plan/2026-11-29.1";

export interface SellerProfile {
    companyName: string;
    industry: string;
    identity: string;
    /** KB snippets about products, pricing, certifications, current partners. */
    knowledgeContext: string;
}

export interface PlanInput {
    program: ProgramRecord;
    profile: SellerProfile;
    territories: Territory[];
    partnerKinds: PartnerKind[];
    sources: { web: boolean; place: boolean; trade: boolean };
}

function territoryLabel(t: Territory): string {
    return t.region ? `${t.region}, ${t.country}` : t.country;
}

/**
 * The planning playbook for what the run looks for: companies that match a
 * description (a `companies` segment), customers, or channel partners.
 */
export function planPlaybookFor(
    partnerKinds: readonly PartnerKind[],
    intent: ProgramRecord["intent"] = "partners"
) {
    if (intent === "companies") return loadPlaybook("plan-companies");
    return loadPlaybook(looksForCustomers(partnerKinds) ? "plan-customer" : "plan");
}

/** A `companies` segment: the description and places, nothing about the seller. */
export function buildCompaniesPlanPrompt(input: PlanInput): string {
    const { program, territories, partnerKinds, sources } = input;
    return [
        `LIST: ${program.name}`,
        `Companies wanted: ${program.offering}`,
        `Industries or kinds: ${program.categories.join(", ") || "(none given)"}`,
        isWorldwide(territories)
            ? "Places: anywhere in the world (choose the six to twelve countries where these companies are most common, and give each query one of them as a two-letter ISO code)"
            : `Places: ${territories.map(territoryLabel).join("; ")}`,
        `Not wanted: ${program.constraints ?? "(none given)"}`,
        `Partner kind to put on every query: ${partnerKinds[0] ?? "distributor"}`,
        "",
        `SOURCES AVAILABLE IN THIS RUN: ${sources.web ? "web search (kind: web)" : "none"}`,
        "",
        isWorldwide(territories)
            ? "Produce the plan. Every query's `territory` is one of the countries you chose."
            : "Produce the plan. Every query's `territory` must be one of the places above.",
    ].join("\n");
}

export function buildPlanPrompt(input: PlanInput): string {
    const { program, profile, territories, partnerKinds, sources } = input;
    const customers = looksForCustomers(partnerKinds);
    const worldwide = isWorldwide(territories);
    const available = [
        sources.web ? "web search (kind: web)" : null,
        sources.place
            ? "place search for physical accounts in a named city/region (kind: place)"
            : null,
        sources.trade ? "customs trade records by HS code or keyword (kind: trade)" : null,
    ]
        .filter(Boolean)
        .join("; ");
    return [
        `SELLER: ${profile.companyName} (${profile.industry})`,
        profile.identity,
        "",
        "SELLER KNOWLEDGE (from their own documents):",
        profile.knowledgeContext || "(none)",
        "",
        `${customers ? "SEGMENT" : "PROGRAM"}: ${program.name}`,
        `Offering: ${program.offering}`,
        customers
            ? `Buyer types: ${program.categories.join(", ") || "(none given: infer them from the offering and the seller's documents)"}`
            : `Categories: ${program.categories.join(", ") || "(none given)"}`,
        `HS codes: ${program.hsCodes.join(", ") || "(none given)"}`,
        worldwide
            ? "Territories: anywhere in the world (choose the countries; see the playbook)"
            : `Territories: ${territories.map(territoryLabel).join("; ")}`,
        `Partner kinds wanted: ${partnerKinds.join(", ")}`,
        `${customers ? "Not a fit" : "Constraints"}: ${program.constraints ?? "(none given)"}`,
        "",
        `SOURCES AVAILABLE IN THIS RUN: ${available || "none"}`,
        "",
        worldwide
            ? "Produce the discovery plan. Give every query a territory in one of the countries you chose, written as its two-letter ISO 3166 code (`SG`, `GR`, `NO`, not the country's name), and a `partnerKind` from the kinds wanted. Only use query kinds from the available sources."
            : "Produce the discovery plan. Every query's `territory` must be one of the territories above and its `partnerKind` one of the kinds wanted. Only use query kinds from the available sources.",
    ].join("\n");
}

export async function planDiscovery(
    input: PlanInput
): Promise<{ plan: DiscoveryPlan; modelId?: string; playbookHash: string }> {
    const companies = input.program.intent === "companies";
    const playbook = planPlaybookFor(input.partnerKinds, input.program.intent);
    const resolved = resolveChatModel({ route: "fast", temperature: 0.2 });
    const raw = await invokeStructured(
        resolved,
        PlanFromModelSchema,
        [
            new SystemMessage(playbook.content),
            new HumanMessage(companies ? buildCompaniesPlanPrompt(input) : buildPlanPrompt(input)),
        ],
        { name: "discovery_plan" }
    );
    return {
        plan: withQueries(sanitizePlan(planFromModel(raw), input)),
        modelId: resolved.modelId,
        playbookHash: playbook.hash,
    };
}

/**
 * The plan as the model is asked for it: every field named, few constraints.
 * The strict plan schema's limits made the model's provider refuse it as a
 * response format, and the model writes a query's territory as `"SG"`,
 * `"Singapore"` or `{ "country": "SG" }` and often leaves out its rationale.
 * planFromModel reads all of those and keeps the queries that are valid.
 */
export const PlanFromModelSchema = z.object({
    adjacentBrands: z.array(z.string()).optional(),
    strategy: z.string().optional(),
    queries: z.array(
        z.object({
            kind: z.enum(["web", "place", "trade"]),
            territory: z.union([
                z.string(),
                z.object({
                    country: z.string(),
                    region: z.string().optional(),
                    radiusMeters: z.number().optional(),
                }),
            ]),
            partnerKind: z.string(),
            query: z.string(),
            label: z.string().optional(),
            rationale: z.string().optional(),
            categoryIds: z.array(z.string()).optional(),
        })
    ),
});

/** A country as a model writes it, "SG" or "Singapore", as its code when the table knows it. */
function countryCode(country: string): string {
    const trimmed = country.trim();
    // ISO writes the United Kingdom as GB; models often write UK.
    if (trimmed.length <= 2) return trimmed.toUpperCase() === "UK" ? "GB" : trimmed.toUpperCase();
    return countriesMentioned(trimmed)[0] ?? trimmed;
}

/**
 * The model's plan as a discovery plan: territories as codes, a missing
 * label or rationale filled in, and any query that is still not valid
 * dropped rather than failing the plan. Throws when no query is left.
 */
export function planFromModel(raw: z.infer<typeof PlanFromModelSchema>): DiscoveryPlan {
    const queries: PlannedSourceQuery[] = [];
    for (const q of raw.queries) {
        const territory =
            typeof q.territory === "string"
                ? { country: countryCode(q.territory) }
                : { ...q.territory, country: countryCode(q.territory.country) };
        const parsed = PlannedSourceQuerySchema.safeParse({
            ...q,
            territory,
            query: q.query.trim().slice(0, 300),
            // A blank label is no label.
            label: q.label?.trim() ? q.label.trim().slice(0, 64) : "company",
            rationale: (q.rationale ?? "").slice(0, 400),
        });
        if (parsed.success) queries.push(parsed.data);
    }
    if (queries.length === 0)
        throw new Error("The planner returned no usable search query; try the run again.");
    return DiscoveryPlanSchema.parse({
        adjacentBrands: (raw.adjacentBrands ?? [])
            .map(b => b.trim().slice(0, 128))
            .filter(Boolean)
            .slice(0, 12),
        strategy: (raw.strategy ?? "").slice(0, 2000),
        queries: queries.slice(0, 60),
    });
}

/**
 * A plan with something to search. Clean-up can leave none (a plan for
 * customers whose every query looked for distributors): the run fails with
 * that sentence and can be started again, instead of searching nothing.
 */
export function withQueries(plan: DiscoveryPlan): DiscoveryPlan {
    if (plan.queries.length === 0)
        throw new Error(
            "The planner wrote no search this run can use (every one was for a channel, a source that is off, or a place outside the segment); start the run again."
        );
    return plan;
}

/** Channel roles in a query's words ("distributors", "Großhändler"). */
const CHANNEL_STEMS = [
    "distributor",
    "reseller",
    "wholesaler",
    "dealer",
    "stockist",
    "importer",
    "großhändler",
    "groothandel",
    "grossist",
    "vertriebspartner",
    "revendeur",
    "distribuidor",
];

/**
 * A query that looks for a channel rather than for buyers: a brand-channel
 * query, or one naming a channel role that no buyer type names.
 */
function looksForChannel(query: { query: string; label: string }, buyerWords: string): boolean {
    if (query.label === "brand-channel") return true;
    const words = query.query.toLowerCase();
    return CHANNEL_STEMS.some(stem => words.includes(stem) && !buyerWords.includes(stem));
}

/**
 * Deterministic clean-up of a model-produced plan: drop queries for sources
 * that are not available, for territories or kinds outside the run, and
 * queries that name the seller (they find the seller, not its channels). A
 * worldwide run keeps any country the planner chose. A run for customers
 * drops queries that look for a channel (distributors, resellers, dealers…)
 * unless a buyer type is one, and files every query under `customer`.
 */
export function sanitizePlan(plan: DiscoveryPlan, input: PlanInput): DiscoveryPlan {
    const worldwide = isWorldwide(input.territories);
    // A `companies` list asks for whatever its description says, distributors
    // included: the customer rules below are for a segment of buyers.
    const customers = looksForCustomers(input.partnerKinds) && input.program.intent !== "companies";
    const buyerWords = input.program.categories.join(" ").toLowerCase();
    const territoryKeys = new Set(input.territories.map(t => `${t.country}|${t.region ?? ""}`));
    const countries = new Set(input.territories.map(t => t.country));
    const kinds = new Set(input.partnerKinds);
    const sellerName = input.profile.companyName.trim().toLowerCase();
    // A `companies` list has no partner role, and map or customs searches do
    // not find companies by industry or size: web queries only, kind ignored.
    const companies = input.program.intent === "companies";
    // Snap a country-only territory onto the program's matching territory so
    // place queries inherit region and radius before the region check below.
    const byCountry = new Map(input.territories.map(t => [t.country, t]));
    const snapped = plan.queries.map(query => {
        const match = query.territory.region ? null : byCountry.get(query.territory.country);
        const placed = match ? { ...query, territory: match } : query;
        return customers ? { ...placed, partnerKind: CUSTOMER_KIND } : placed;
    });
    const queries = snapped.filter(query => {
        if (customers && looksForChannel(query, buyerWords)) return false;
        if (query.kind === "web" && !input.sources.web) return false;
        if (query.kind === "place" && !input.sources.place) return false;
        if (query.kind === "trade" && !input.sources.trade) return false;
        if (companies && query.kind !== "web") return false;
        if (!companies && !kinds.has(query.partnerKind)) return false;
        const key = `${query.territory.country}|${query.territory.region ?? ""}`;
        if (!worldwide && !territoryKeys.has(key) && !countries.has(query.territory.country))
            return false;
        if (query.kind === "place" && !query.territory.region) return false;
        if (sellerName.length >= 4 && query.query.toLowerCase().includes(sellerName)) return false;
        return true;
    });
    const fallbackKind = input.partnerKinds[0];
    return {
        ...plan,
        queries:
            companies && fallbackKind
                ? queries.map(q =>
                      kinds.has(q.partnerKind) ? q : { ...q, partnerKind: fallbackKind }
                  )
                : queries,
    };
}
