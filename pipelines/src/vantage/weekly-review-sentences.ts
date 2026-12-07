import type { WeeklyReviewScalarRejectionReason } from "./weekly-review-scalar-reasons";

const citationGroups =
    /\[\[([^\[\]]+)\]\]|\[([^\[\]]+)\]|(?<![\p{L}\p{N}_:@/\-])(?:doc|unit|company):[\p{L}\p{N}_:@/\-]+(?![\p{L}\p{N}_:@/\-]|\.[\p{L}\p{N}_:@/\-])/gu;
// Strip display markers for the boundary check only. Ref validation and
// ownership still use the exact frozen refs on the original string.
const inlineCitations =
    /\[\[?\s*(?:doc|unit|company):[^\[\]\r\n]+\]\]?|(?<![\p{L}\p{N}_:/-])(?:doc|unit|company):[\p{L}\p{N}_:@/-]+(?:\.[\p{L}\p{N}_:@/-]+)*/gu;
const citationMarker = "\u0000";
const trailingClosers = /[\p{Pe}\p{Pf}"']+$/u;
// A short capitalized token is ambiguous even when ICU reports a break.
// Count letters across internal periods so initials follow the same rule.
const shortCapitalizedToken = /(?:^|[^\p{L}.'\u2019\u2010\u2011-])([\p{Lu}][\p{L}.]*)\.$/u;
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
    const prose = knownCitations(markedLinks, frozenRefs)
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
function knownCitations(text: string, frozenRefs: ReadonlySet<string>) {
    return [...text.matchAll(citationGroups)].flatMap(match => {
        const refs = (match[1] ?? match[2] ?? match[0]).trim().split(/[\s,;|]+/u);
        return refs.every(ref => frozenRefs.has(ref))
            ? [{ start: match.index, end: match.index + match[0].length, refs }]
            : [];
    });
}

export function weeklyReviewKnownInlineRefs(text: string, frozenRefs: ReadonlySet<string>) {
    return knownCitations(text, frozenRefs).flatMap(citation => citation.refs);
}

export function weeklyReviewStartsWithScopeQualifier(text: string): boolean {
    return /^(?:only\b|unless\b|except\b|subject to\b|provided\b|conditional\b|conditioned\b|contingent\b|limited to\b|restricted to\b|pending\b|until\b|if\b|but\b|however\b|yet\b|although\b|without\b|for (?:staging|testing|internal|demo)\b|(?:this|that|it|the approval)\s+(?:is|remains|applies|requires|does|only|must|cannot)\b)/i.test(
        text.trimStart()
    );
}
