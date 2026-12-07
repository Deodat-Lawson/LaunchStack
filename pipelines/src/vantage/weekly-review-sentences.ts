import type { WeeklyReviewScalarRejectionReason } from "./weekly-review-scalar-reasons";

const sentenceSegmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const citationGroups =
    /\[\[([^\[\]]+)\]\]|\[([^\[\]]+)\]|(?<![\p{L}\p{N}_:@/\-])(?:doc|unit|company):[\p{L}\p{N}_:@/\-]+(?![\p{L}\p{N}_:@/\-]|\.[\p{L}\p{N}_:@/\-])/gu;
// Strip display markers for the boundary check only. Ref validation and
// ownership still use the exact frozen refs on the original string.
const inlineCitations =
    /\[\[?\s*(?:doc|unit|company):[^\[\]\r\n]+\]\]?|(?<![\p{L}\p{N}_:/-])(?:doc|unit|company):[\p{L}\p{N}_:@/-]+(?:\.[\p{L}\p{N}_:@/-]+)*/gu;
const citationMarker = "\u0000";
const trailingClosers = /[\p{Pe}\p{Pf}"']+$/u;
const terminal = /\p{Sentence_Terminal}$/u;
const numberedMarker =
    /(?:^|[\r\n\u2028\u2029])\s*(?:(?:step|item)\s+)?\(?(?:\p{Nd}+(?:\.\p{Nd}+)*|[a-z])\)?[.)]$/iu;
const lineBreak = /[\r\n\u2028\u2029]/u;
const scopeQualifier =
    /(?<![\p{L}\p{M}\p{N}_])(?:only|except|unless|but|however|although|pending|subject\s+to|until|limited\s+to|provided\s+that|not\s+yet|conditional|excluding)(?![\p{L}\p{M}\p{N}_])/iu;
// A short capitalized token is ambiguous even when ICU reports a break.
// Count letters across internal periods so initials follow the same rule.
const shortCapitalizedToken = /(?:^|[^\p{L}.'\u2019\u2010\u2011-])([\p{Lu}][\p{L}.]*)\.$/u;
const ambiguousPeriod = /(?:(?:^|[^\p{L}])(?:\p{L}\.)*\p{L}|\.\.)\.$/iu;
const incompleteLastWords = new Set(
    (
        "aboard about above across after against along alongside amid among around as at before behind below beneath beside besides between beyond by concerning considering despite down during except excluding following for from in including inside into like near of off on onto opposite outside over past per regarding round since than through throughout till to toward towards under underneath unlike until up upon versus via with within without " +
        "a an the " +
        "and or but nor so because although though if unless whether while whereas once lest " +
        "am is are was were be being been have has had having do does did doing can could may might must shall should will would ought " +
        "isn't aren't wasn't weren't hasn't haven't hadn't doesn't don't didn't can't couldn't mightn't mustn't shan't shouldn't won't wouldn't"
    ).split(" ")
);

function ambiguousAbbreviation(text: string) {
    const token = shortCapitalizedToken.exec(text)?.[1];
    return token !== undefined && token.replaceAll(".", "").length <= 5;
}

function markMarkdownLinks(text: string) {
    let prose = "";
    let afterLink = 0;
    // Keep complete inline links out of the lexical check, including plain
    // display labels and destinations with balanced or escaped parentheses.
    for (const match of text.matchAll(/\[(?:[^\[\]\r\n]|\[[^\[\]\r\n]*\])*\]\(/gu)) {
        if (match.index < afterLink) continue;
        let depth = 1;
        let end = match.index + match[0].length;
        for (; end < text.length && depth; end++) {
            const char = text[end];
            if (char === "\r" || char === "\n") break;
            if (char === "\\") end++;
            else if (char === "(") depth++;
            else if (char === ")") depth--;
        }
        if (depth) continue;
        prose += text.slice(afterLink, match.index) + citationMarker;
        afterLink = end;
    }
    return prose + text.slice(afterLink);
}

type SentenceRejection = Extract<
    WeeklyReviewScalarRejectionReason,
    "incomplete_ending" | "abbreviation_boundary"
>;

export function weeklyReviewSentenceRejection(
    text: string,
    frozenRefs: ReadonlySet<string> = new Set()
): SentenceRejection | undefined {
    const markedLinks = markMarkdownLinks(text.replaceAll(citationMarker, ""));
    const prose = weeklyReviewInlineCitations(markedLinks, frozenRefs)
        .reduceRight(
            (value, citation) =>
                value.slice(0, citation.start) + citationMarker + value.slice(citation.end),
            markedLinks
        )
        .replace(inlineCitations, citationMarker)
        .replace(/<[^<>\r\n]+>|[*_~\x60]+/gu, "")
        // Treat separators between citation markers as part of the group.
        // Parenthetical wrappers may surround individual refs or the group.
        .replace(/(?:\(\s*)*\u0000(?:\s*\))*(?:\s*[,;]\s*(?:\(\s*)*\u0000(?:\s*\))*)*/gu, "")
        .replace(/\([\s,;|()]*\)/gu, "")
        .replace(/\s+([.!?。！？,;])(?=[\p{Pe}\p{Pf}"']*\s*$)/u, "$1")
        .trim()
        .replace(trailingClosers, "")
        .trim();
    if (ambiguousAbbreviation(prose)) return "abbreviation_boundary";
    if (!prose || /(?:\.\.|\u2026|[,;:\u2014-])$/u.test(prose)) return "incomplete_ending";
    const lastWord = /([\p{L}]+(?:['\u2019\u2010\u2011-][\p{L}]+)*)[\p{Sentence_Terminal}]*$/u.exec(
        prose
    )?.[1];
    if (lastWord && incompleteLastWords.has(lastWord.toLowerCase().replaceAll("\u2019", "'")))
        return "incomplete_ending";
}

export function weeklyReviewTextIsComplete(text: string, frozenRefs?: ReadonlySet<string>) {
    return weeklyReviewSentenceRejection(text, frozenRefs) === undefined;
}
/** Locate exact frozen citation groups without interpreting the surrounding text. */
export function weeklyReviewInlineCitations(text: string, frozenRefs: ReadonlySet<string>) {
    return [...text.matchAll(citationGroups)].flatMap(match => {
        const refs = (match[1] ?? match[2] ?? match[0]).trim().split(/[\s,;|]+/u);
        return refs.every(ref => frozenRefs.has(ref))
            ? [{ start: match.index, end: match.index + match[0].length, refs }]
            : [];
    });
}

export function weeklyReviewKnownInlineRefs(text: string, frozenRefs: ReadonlySet<string>) {
    return weeklyReviewInlineCitations(text, frozenRefs).flatMap(citation => citation.refs);
}

export function weeklyReviewStartsWithScopeQualifier(text: string): boolean {
    return /^(?:only\b|unless\b|except\b|subject to\b|provided\b|conditional\b|conditioned\b|contingent\b|limited to\b|restricted to\b|pending\b|until\b|if\b|but\b|however\b|yet\b|although\b|without\b|for (?:staging|testing|internal|demo)\b|(?:this|that|it|the approval)\s+(?:is|remains|applies|requires|does|only|must|cannot)\b)/i.test(
        text.trimStart()
    );
}

type SentenceFit = { text: string; dropped: number; removedRefs: string[] };

/** Keep a complete prefix only when the removed prose has no scope markers. */
export function inspectWeeklyReviewSentenceFit(
    text: string,
    limit: number,
    frozenRefs: ReadonlySet<string>
):
    | { fit: SentenceFit; reason?: never; guarded?: never }
    | { fit?: never; reason: SentenceRejection | "over_limit"; guarded?: true } {
    // Keep UTF-16 offsets aligned with the original text while masking citation
    // groups, so citations cannot create cuts or masquerade as qualifier words.
    const citations = weeklyReviewInlineCitations(text, frozenRefs);
    let prose = "";
    let afterCitation = 0;
    for (const citation of citations) {
        const gap = text.slice(afterCitation, citation.start);
        prose +=
            afterCitation > 0 && /^[\s,;|]+$/u.test(gap) && /[,;|]/u.test(gap)
                ? gap.replace(/[,;|]/gu, " ")
                : gap;
        prose += " ".repeat(citation.end - citation.start);
        afterCitation = citation.end;
    }
    prose += text.slice(afterCitation);
    const segments = [...sentenceSegmenter.segment(prose)].filter(item => item.segment.trim());
    const cuts: { offset: number; sentence: number }[] = [];
    let sentence = 0;
    let rejectedBoundary: SentenceRejection | undefined;
    for (const [index, item] of segments.slice(0, -1).entries()) {
        const segment = item.segment.trimEnd();
        const end = segment.replace(trailingClosers, "");
        const punctuation = item.index + segment.length;
        const decimalContinuation =
            /\p{Nd}\.$/u.test(end) && /^\s*\p{Nd}/u.test(prose.slice(punctuation));
        const rejection = ambiguousPeriod.test(end)
            ? "abbreviation_boundary"
            : weeklyReviewSentenceRejection(text.slice(item.index, punctuation), frozenRefs);
        if (!terminal.test(end) || rejection || numberedMarker.test(end) || decimalContinuation) {
            if (rejection && punctuation <= limit && terminal.test(end))
                rejectedBoundary ??= rejection;
            continue;
        }
        sentence++;
        const next = segments[index + 1]!.index;
        const between = citations.filter(
            citation => citation.start >= punctuation && citation.end <= next
        );
        if (!between.length) {
            cuts.push({ offset: next, sentence });
            continue;
        }
        const first = between[0]!;
        const last = between.at(-1)!;
        if (lineBreak.test(text.slice(first.end, last.start))) continue;
        const before = text.slice(punctuation, first.start);
        const after = text.slice(last.end, next);
        // An adjacent citation belongs to the preceding sentence. A citation on
        // the next sentence's line belongs to that sentence.
        if (!before || (!lineBreak.test(before) && lineBreak.test(after)))
            cuts.push({ offset: next, sentence });
        else if (lineBreak.test(before) && !lineBreak.test(after))
            cuts.push({ offset: first.start, sentence });
        // A space-separated citation between two sentences can support either.
    }
    for (const cut of cuts.reverse()) {
        const prefix = text.slice(0, cut.offset).trimEnd();
        if (prefix.trim().length > limit) continue;
        // The longest fitting prefix removes the shortest suffix. If that
        // suffix contains a marker, every shorter prefix would also remove it.
        if (scopeQualifier.test(prose.slice(cut.offset)))
            return { reason: "over_limit", guarded: true };
        return {
            fit: {
                text: prefix,
                dropped: sentence - cut.sentence + 1,
                removedRefs: citations
                    .filter(citation => citation.start >= cut.offset)
                    .flatMap(citation => citation.refs),
            },
        };
    }
    return { reason: rejectedBoundary ?? "over_limit" };
}
