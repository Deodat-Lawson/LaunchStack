import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const normalize = text => String(text).normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const stop = new Set(
    "a an the of to in on at for and or is are was were be been with by as this that it its from has have had".split(
        " "
    )
);
const words = text => [
    ...new Set((normalize(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter(word => !stop.has(word))),
];
const numbers = text => normalize(text).match(/\b\d+(?:[.,]\d+)*(?:%|\b)/g) ?? [];
const negated = text =>
    /\b(no|not|never|without|unapproved|unresolved|missing|cannot)\b|未|不|没有/.test(
        normalize(text)
    );
const hash = text => createHash("sha256").update(text, "utf8").digest("hex");
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

function factualUnits(report) {
    const units = [];
    for (const [index, figure] of (report.keyFigures ?? []).entries()) {
        units.push({
            id: `keyFigures.${index}`,
            text: `${figure.label} ${figure.value}`,
            refs: figure.refs ?? [],
        });
    }
    for (const [index, topic] of (report.topics ?? []).entries()) {
        for (const kind of ["facts", "conflicts"]) {
            for (const [item, claim] of (topic[kind] ?? []).entries()) {
                units.push({
                    id: `topics.${index}.${kind}.${item}`,
                    text: claim.text,
                    refs: claim.refs ?? [],
                });
            }
        }
        if (topic.recommendation?.refs?.length) {
            units.push({
                id: `topics.${index}.recommendation`,
                text: topic.recommendation.because,
                refs: topic.recommendation.refs,
            });
        }
    }
    return units;
}

function scoreClaim(claim, sources) {
    const cited = claim.refs.map(ref => sources.get(ref));
    if (!cited.length || cited.some(source => !source))
        return { ...claim, status: "unsupported", reason: "missing_cited_source", evidence: [] };
    if (
        cited.some(
            source =>
                typeof source.text !== "string" ||
                (source.hash && hash(source.text) !== source.hash)
        )
    ) {
        return { ...claim, status: "unsupported", reason: "source_hash_mismatch", evidence: [] };
    }
    const quoted = [...claim.text.matchAll(/[“"]([^”"]{3,})[”"]/g)].map(match => match[1]);
    if (quoted.some(quote => !cited.some(source => source.text.includes(quote)))) {
        return {
            ...claim,
            status: "unsupported",
            reason: "quote_missing_from_cited_source",
            evidence: [],
        };
    }
    const tokens = words(claim.text);
    let best = null;
    for (const source of cited) {
        const candidates = source.text
            .split(/\r?\n/)
            .flatMap(line => [...sentences.segment(line)].map(item => item.segment));
        for (const sentence of candidates) {
            const normalized = normalize(sentence);
            const sourceWords = new Set(words(sentence));
            const overlap = tokens.length
                ? tokens.filter(token => sourceWords.has(token)).length / tokens.length
                : 0;
            const exact = normalized.includes(normalize(claim.text));
            const numeric = numbers(claim.text).every(number => numbers(sentence).includes(number));
            const polarity = negated(claim.text) === negated(sentence);
            const candidate = {
                ref: source.ref,
                quote: sentence.trim(),
                lexicalOverlap: overlap,
                exact,
                numeric,
                polarity,
            };
            if (
                !best ||
                overlap > best.lexicalOverlap ||
                (overlap === best.lexicalOverlap && numeric && polarity)
            )
                best = candidate;
        }
    }
    const supported =
        best && best.numeric && best.polarity && (best.exact || best.lexicalOverlap >= 0.8);
    const contradiction = best && best.lexicalOverlap >= 0.6 && (!best.numeric || !best.polarity);
    return {
        ...claim,
        status: supported ? "supported" : contradiction ? "unsupported" : "needs_review",
        reason: supported
            ? "exact_cited_evidence"
            : contradiction
              ? "numeric_or_negation_mismatch"
              : "insufficient_lexical_evidence",
        evidence: best
            ? [{ ref: best.ref, quote: best.quote, lexicalOverlap: best.lexicalOverlap }]
            : [],
    };
}

/** Offline evidence screening. Every supported unit returns an exact source excerpt.
 * Lexical overlap is a transparent heuristic and requires human semantic review.
 * Coverage aliases are supplied by the dataset adapter and evaluated per topic.
 */
export function scoreBrief(input) {
    if (!input?.brief?.report || !Array.isArray(input.expectedFindings))
        throw Error("invalid_score_input");
    const sources = input.brief.evidence?.inputSnapshot?.sources;
    if (
        !Array.isArray(sources) ||
        new Set(sources.map(source => source.ref)).size !== sources.length
    )
        throw Error("invalid_frozen_source_registry");
    const units = factualUnits(input.brief.report);
    const claims = units.map(claim =>
        scoreClaim(claim, new Map(sources.map(source => [source.ref, source])))
    );
    const passages = [
        ...units.map(unit => unit.text),
        ...(input.brief.report.topics ?? []).map(topic =>
            [
                topic.title,
                ...(topic.facts ?? []).map(item => item.text),
                ...(topic.conflicts ?? []).map(item => item.text),
                topic.recommendation?.call,
                topic.recommendation?.because,
                ...(topic.unknowns ?? []),
            ]
                .filter(Boolean)
                .join("\n")
        ),
    ].map(normalize);
    const findings = input.expectedFindings.map(finding => {
        if (
            !finding.id ||
            typeof finding.statement !== "string" ||
            typeof finding.quote !== "string" ||
            !finding.quote.trim() ||
            !finding.groups?.length ||
            finding.groups.some(
                group =>
                    !group.length || group.some(alias => typeof alias !== "string" || !alias.trim())
            )
        )
            throw Error("invalid_expected_finding");
        const matches = passages.map(passage =>
            finding.groups.map(group => group.some(alias => passage.includes(normalize(alias))))
        );
        const best =
            matches.sort((a, b) => b.filter(Boolean).length - a.filter(Boolean).length)[0] ??
            finding.groups.map(() => false);
        const count = best.filter(Boolean).length;
        return {
            id: finding.id,
            statement: finding.statement,
            quote: finding.quote,
            status: count === finding.groups.length ? "present" : count ? "partial" : "missed",
            matchedGroups: count,
            totalGroups: finding.groups.length,
        };
    });
    const supported = claims.filter(claim => claim.status === "supported").length;
    const present = findings.filter(finding => finding.status === "present").length;
    const partial = findings.filter(finding => finding.status === "partial").length;
    return {
        schemaVersion: "vantage-offline-brief-score/v1",
        method: "Exact cited excerpts with numeric and negation checks, plus a lexical-overlap threshold of 0.8. Human semantic review required.",
        exclusions: [
            "Uncited headline, brief and summary display prose",
            "Recommendation call as advice",
            "Uncited rationale and next-step prose",
        ],
        claims,
        findings,
        aggregate: {
            claims: claims.length,
            supported,
            unsupported: claims.filter(claim => claim.status === "unsupported").length,
            needsReview: claims.filter(claim => claim.status === "needs_review").length,
            faithfulness: claims.length ? supported / claims.length : null,
            findings: findings.length,
            present,
            partial,
            missed: findings.length - present - partial,
            coverage: findings.length ? (present + partial * 0.5) / findings.length : null,
        },
    };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        if (process.argv.length !== 3) throw Error("usage_node_vantage_brief_score_input_json");
        console.log(
            JSON.stringify(scoreBrief(JSON.parse(readFileSync(process.argv[2], "utf8"))), null, 2)
        );
    } catch (error) {
        console.error(error instanceof Error ? error.message : "score_failed");
        process.exitCode = 1;
    }
}
