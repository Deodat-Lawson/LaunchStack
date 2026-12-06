/**
 * Is a company someone who would buy what the segment sells? By meaning, not
 * by shared words.
 *
 * The brief (what the segment sells, who buys it, and the company's own
 * profile) and each company's own words (name, directory categories,
 * description, later its dossier) are embedded. A company's relevance is how
 * much closer it sits to the brief than to a plain "a business": the embedding
 * model's baseline similarity between any two business descriptions cancels
 * out, so the same rule holds on any embedding model without a tuned cutoff.
 * Above zero, the company reads more like the buyer than like business in
 * general; at one, it reads like the brief itself.
 *
 * Where a chat model is configured, the closest companies are then checked
 * with it ("would this business plausibly buy this?"); a no, with its reason,
 * takes a company off the shortlist.
 *
 * With no embedding model, relevance falls back to word overlap (./score's
 * categoryCoverage) and the run says so.
 */
import type { SellerProfile } from "./plan";
import {
    looksForCustomers,
    type PartnerKind,
    type ProgramIntent,
    type ProgramRecord,
} from "./types";
import { categoryCoverage, textTerms } from "./score";

export type EmbedTexts = (texts: string[]) => Promise<number[][]>;

export interface FitVerdict {
    fit: boolean;
    reason: string;
}

/** A chat-model check of candidates against the brief; ids it leaves out are not judged. */
export type JudgeFit = (args: {
    brief: string;
    /** Where the seller wants them: "Baltimore, United States; Netherlands". */
    where: string;
    /** The company's profile and knowledge base: what it sells and to whom. */
    seller?: SellerContext | null;
    candidates: Array<{ id: string; name: string; text: string }>;
    /**
     * `buyer` (default): would it buy what the seller offers? `match`: does it
     * match the description in the brief (a `companies` segment)?
     */
    question?: JudgeQuestion;
}) => Promise<Map<string, FitVerdict>>;

export type JudgeQuestion = "buyer" | "match";

/** The judge question a segment asks of each company. */
export function judgeQuestionFor(program: { intent?: ProgramIntent }): JudgeQuestion {
    return program.intent === "companies" ? "match" : "buyer";
}

/** What every company is compared against so the model's baseline cancels out. */
export const BASELINE_TEXT = "A business.";

/** The seller, in its own profile's words: what matching reads about the company. */
export type SellerContext = Pick<SellerProfile, "identity"> &
    Partial<Pick<SellerProfile, "knowledgeContext">>;

const SELLER_IN_BRIEF = 500;

/**
 * Who the segment wants, in one paragraph, from the segment and the company's
 * own profile: the text companies are matched against.
 */
export function buyerBrief(
    program: Pick<ProgramRecord, "offering" | "categories" | "constraints"> & {
        intent?: ProgramIntent;
    },
    partnerKinds: readonly PartnerKind[],
    seller?: SellerContext | null
): string {
    // A `companies` segment describes the companies themselves: match that,
    // with no seller, product or partner role in the way.
    if (program.intent === "companies")
        return [
            `Companies matching this description: ${program.offering.trim()}`,
            program.categories.length > 0
                ? `Industries or kinds: ${program.categories.join(", ")}.`
                : "",
            program.constraints ? `Not wanted: ${program.constraints}` : "",
        ]
            .filter(Boolean)
            .join(" ");
    // A customer is any business of the buyer types that would buy it: the
    // brief names them and nothing about channels, so a shipping line reads
    // as a buyer of shipping software instead of as "not a distributor".
    if (looksForCustomers(partnerKinds))
        return [
            `Businesses that would buy what this seller offers, for their own business: ${program.offering.trim()}`,
            program.categories.length > 0 ? `Buyer types: ${program.categories.join(", ")}.` : "",
            program.constraints ? `Not a fit: ${program.constraints}` : "",
            seller?.identity.trim()
                ? `Seller: ${seller.identity.trim().slice(0, SELLER_IN_BRIEF)}`
                : "",
        ]
            .filter(Boolean)
            .join(" ");
    return [
        `Businesses that would buy, stock or resell what this seller offers: ${program.offering.trim()}`,
        program.categories.length > 0
            ? `Buyer types or categories: ${program.categories.join(", ")}.`
            : "",
        partnerKinds.length > 0 ? `As: ${partnerKinds.join(", ")}.` : "",
        program.constraints ? `Constraints: ${program.constraints}` : "",
        seller?.identity.trim()
            ? `Seller: ${seller.identity.trim().slice(0, SELLER_IN_BRIEF)}`
            : "",
    ]
        .filter(Boolean)
        .join(" ");
}

/** A company's own words, the way it is matched. */
export function companyText(org: {
    name: string;
    categories?: readonly string[];
    description?: string | null;
    extra?: readonly string[];
}): string {
    return [
        org.name,
        org.categories?.length ? `(${org.categories.join(", ")})` : "",
        org.description ?? "",
        ...(org.extra ?? []),
    ]
        .filter(Boolean)
        .join(". ")
        .slice(0, 2_000);
}

export function cosine(a: readonly number[], b: readonly number[]): number {
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i]! * b[i]!;
        na += a[i]! * a[i]!;
        nb += b[i]! * b[i]!;
    }
    return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

const BATCH = 64;

/** A brief, embedded once: what each company's text is measured against. */
export interface RelevanceMeter {
    /** Relevance of each text to the brief, and each text's embedding, in the order given. */
    measure(texts: readonly string[]): Promise<{ scores: number[]; vectors: number[][] }>;
}

/**
 * Relevance in (-∞, 1]: (sim(text, brief) − sim(text, baseline)) / (1 −
 * sim(brief, baseline)). Above zero is relevant.
 */
export async function relevanceMeter(embed: EmbedTexts, brief: string): Promise<RelevanceMeter> {
    const [briefVector, baselineVector] = await embed([brief, BASELINE_TEXT]);
    if (!briefVector || !baselineVector) throw new Error("The embedder returned no vectors");
    const span = 1 - cosine(briefVector, baselineVector);
    return {
        async measure(texts) {
            const scores: number[] = [];
            const vectors: number[][] = [];
            for (let i = 0; i < texts.length; i += BATCH) {
                for (const v of await embed(texts.slice(i, i + BATCH))) {
                    const toBrief = cosine(v, briefVector);
                    const toBaseline = cosine(v, baselineVector);
                    scores.push(span > 0 ? (toBrief - toBaseline) / span : toBrief - toBaseline);
                    vectors.push(v);
                }
            }
            return { scores, vectors };
        },
    };
}

/** Relevance of each text to the brief (see relevanceMeter). */
export async function semanticRelevance(
    embed: EmbedTexts,
    brief: string,
    texts: readonly string[]
): Promise<number[]> {
    return (await (await relevanceMeter(embed, brief)).measure(texts)).scores;
}

/** Word-overlap relevance in [0, 1]: the fallback when no embedder is configured. */
export function lexicalRelevance(
    program: Pick<ProgramRecord, "categories" | "offering">,
    texts: readonly string[]
): number {
    return categoryCoverage(program, textTerms(texts));
}

export interface Relevance {
    /** By meaning (embeddings) or by shared words (no embedder configured). */
    method: "semantic" | "lexical";
    scores: number[];
    /** By meaning only: each company's embedding, in the order given. A ranking that learns reads them (./learn). */
    vectors?: number[][];
    /** By meaning only: more texts against the same brief (verdicts an earlier run kept). */
    measure?: RelevanceMeter["measure"];
}

/**
 * Relevance of each company to the segment. Semantic when an embedder is
 * given and answers; otherwise lexical, so a run never stops on it.
 */
export async function relevanceOf(
    embed: EmbedTexts | null | undefined,
    program: Pick<ProgramRecord, "offering" | "categories" | "constraints">,
    partnerKinds: readonly PartnerKind[],
    companies: ReadonlyArray<Parameters<typeof companyText>[0]>,
    seller?: SellerContext | null
): Promise<Relevance> {
    if (embed && companies.length > 0) {
        try {
            const meter = await relevanceMeter(embed, buyerBrief(program, partnerKinds, seller));
            const { scores, vectors } = await meter.measure(companies.map(companyText));
            return {
                method: "semantic",
                scores,
                vectors,
                measure: texts => meter.measure(texts),
            };
        } catch (error) {
            console.warn("[distribution] embeddings failed; matching by words instead:", error);
        }
    }
    return {
        method: "lexical",
        scores: companies.map(c =>
            lexicalRelevance(program, [c.name, ...(c.categories ?? []), c.description ?? ""])
        ),
    };
}

/** Relevance as a share in [0, 1] for the fit rubric (a real buyer lands near 0.4). */
export function relevanceShare(relevance: number, method: Relevance["method"]): number {
    if (method === "lexical") return Math.max(0, Math.min(1, relevance * 1.5));
    return Math.max(0, Math.min(1, relevance / 0.4));
}
