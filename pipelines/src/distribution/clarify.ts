/**
 * Questions worth asking before a run: only where the answer would change
 * which companies are found ("based in Los Angeles, or any office there?"),
 * never to fill in a form. At most two, each with a few short answers and
 * the one the model would assume, so a run can always start without them.
 * The answers travel with the run's frozen input (`RunInput.clarifications`)
 * into the plan, the fit check and research.
 */
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { invokeStructured, resolveChatModel } from "@launchstack/llm";
import { z } from "zod";

import type { ProgramSnapshot } from "./types";

export const MAX_CLARIFYING_QUESTIONS = 2;
const MAX_OPTIONS = 4;
const TEXT_MAX = 300;

export interface ClarifyingQuestion {
    id: string;
    question: string;
    /** Two to four short answers; `suggested` is one of them. */
    options: string[];
    /** What the run assumes when the question is skipped. */
    suggested: string;
}

export type ProposeClarifications = (
    program: Pick<
        ProgramSnapshot,
        "intent" | "offering" | "categories" | "targetTerritories" | "constraints"
    >
) => Promise<ClarifyingQuestion[]>;

const QuestionsSchema = z.object({
    questions: z
        .array(
            z.object({
                question: z.string(),
                options: z.array(z.string()),
                suggested: z.string(),
            })
        )
        .max(5),
});

const SYSTEM = `You decide whether a company search needs a question answered before it runs.
Ask only when the description is genuinely ambiguous in a way that would change which companies are found. Examples worth asking: "in Los Angeles" when it is unclear whether companies must be headquartered there or only have an office there; "worth $3B" when it is unclear whether that means revenue, valuation or market value; a kind of buyer that could mean very different businesses.
Do not ask about anything the description already settles, about wording, or for extra detail that would only narrow a clear search. Most descriptions need no question: then return an empty list.
Ask at most ${MAX_CLARIFYING_QUESTIONS} questions. Each has two to ${MAX_OPTIONS} short answers and the answer you would assume if it were skipped, which must be one of them. Keep every question and answer under twenty words.`;

function describe(program: Parameters<ProposeClarifications>[0]): string {
    const places = program.targetTerritories
        .map(t => (t.region ? `${t.region}, ${t.country}` : t.country))
        .join("; ");
    return [
        program.intent === "companies"
            ? `Companies wanted: ${program.offering}`
            : `Looking for buyers of: ${program.offering}`,
        program.categories.length > 0 ? `Kinds of business: ${program.categories.join(", ")}` : "",
        `Where: ${places || "(anywhere)"}`,
        program.constraints ? `Not wanted: ${program.constraints}` : "",
    ]
        .filter(Boolean)
        .join("\n");
}

const clip = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);

/**
 * The model's questions, made safe to show: trimmed, capped, deduplicated,
 * with a suggested answer that is always one of the options.
 */
export function cleanQuestions(raw: z.infer<typeof QuestionsSchema>): ClarifyingQuestion[] {
    const out: ClarifyingQuestion[] = [];
    for (const q of raw.questions) {
        const question = clip(q.question);
        const options = [...new Set(q.options.map(clip).filter(Boolean))].slice(0, MAX_OPTIONS);
        if (!question || options.length < 2) continue;
        if (out.some(o => o.question.toLowerCase() === question.toLowerCase())) continue;
        const suggested = options.find(o => o === clip(q.suggested)) ?? options[0]!;
        out.push({ id: `q${out.length + 1}`, question, options, suggested });
        if (out.length === MAX_CLARIFYING_QUESTIONS) break;
    }
    return out;
}

/** The default clarifier: the workspace's fast chat route. */
export function createClarifier(): ProposeClarifications {
    return async program => {
        const model = resolveChatModel({ route: "fast", temperature: 0 });
        const raw = await invokeStructured(
            model,
            QuestionsSchema,
            [new SystemMessage(SYSTEM), new HumanMessage(describe(program))],
            { name: "prospect_clarify" }
        );
        return cleanQuestions(raw);
    };
}
