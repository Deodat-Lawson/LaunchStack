const sentenceSegmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const citationGroups =
    /\[\[([^\[\]]+)\]\]|\[([^\[\]]+)\]|(?<![\p{L}\p{N}_:@/\-])(?:doc|unit|company):[\p{L}\p{N}_:@/\-]+(?![\p{L}\p{N}_:@/\-]|\.[\p{L}\p{N}_:@/\-])/gu;
const trailingClosers = /[\p{Pe}\p{Pf}"']+$/u;
const terminal = /\p{Sentence_Terminal}$/u;
// ICU can split an abbreviation from its name. Suppress these boundaries even
// at an apparent sentence end, where keeping the prefix would be uncertain.
const suppressedAbbreviations = new Set([
    "adm",
    "amb",
    "apt",
    "asst",
    "assoc",
    "atty",
    "ave",
    "bldg",
    "brig",
    "bros",
    "capt",
    "ch",
    "chap",
    "cmdr",
    "col",
    "comm",
    "corp",
    "cpl",
    "dept",
    "dist",
    "dr",
    "e.g",
    "ed",
    "eds",
    "engr",
    "eq",
    "eqs",
    "esq",
    "etc",
    "ex",
    "fig",
    "figs",
    "gen",
    "gov",
    "hon",
    "i.e",
    "inc",
    "jr",
    "ltd",
    "lt",
    "maj",
    "messrs",
    "mfg",
    "mme",
    "mmes",
    "mr",
    "mrs",
    "ms",
    "msgr",
    "mx",
    "no",
    "nos",
    "p",
    "pp",
    "a.m",
    "p.m",
    "pres",
    "prof",
    "pt",
    "pts",
    "ref",
    "refs",
    "rep",
    "reps",
    "rev",
    "rt",
    "sec",
    "secs",
    "sen",
    "sens",
    "sgt",
    "sr",
    "st",
    "supt",
    "univ",
    "vol",
    "vols",
    "vs",
]);
const ambiguousPeriod = /(?:(?:^|[^\p{L}])(?:\p{L}\.)*\p{L}|\.\.)\.$/iu;
const incompleteEnding =
    /\b(?:a|an|the|and|or|but|because|although|if|unless|until|whether|while|with|without|from|into|onto|of|to|via)\.$/iu;
const numberedMarker =
    /(?:^|[\r\n\u2028\u2029])\s*(?:(?:step|item)\s+)?\(?(?:\p{Nd}+(?:\.\p{Nd}+)*|[a-z])\)?[.)]$/iu;
const lineBreak = /[\r\n\u2028\u2029]/u;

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

/** Keep the longest original prefix that ends at a complete sentence. */
export function fitWeeklyReviewSentences(
    text: string,
    limit: number,
    frozenRefs: ReadonlySet<string>
): { text: string; dropped: number; removedRefs: string[] } | undefined {
    // Mask citation groups at the same UTF-16 offsets. Trailing groups then
    // belong to the previous sentence and citations inside prose cannot create
    // false sentence boundaries.
    const citations = knownCitations(text, frozenRefs);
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
    for (const [index, item] of segments.slice(0, -1).entries()) {
        const segment = item.segment.trimEnd();
        const end = segment.replace(trailingClosers, "");
        const punctuation = item.index + segment.length;
        const lastWord = /([\p{L}]+(?:\.[\p{L}]+)*)\.$/u.exec(end)?.[1]?.toLowerCase();
        const decimalContinuation =
            /\p{Nd}\.$/u.test(end) && /^\s*\p{Nd}/u.test(prose.slice(punctuation));
        if (
            !terminal.test(end) ||
            ambiguousPeriod.test(end) ||
            suppressedAbbreviations.has(lastWord ?? "") ||
            incompleteEnding.test(end) ||
            numberedMarker.test(end) ||
            decimalContinuation
        )
            continue;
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
        // Citation-only text on a line with a sentence attaches to that
        // sentence. An adjacent group belongs to the preceding sentence.
        if (!before || (!lineBreak.test(before) && lineBreak.test(after)))
            cuts.push({ offset: next, sentence });
        else if (lineBreak.test(before) && !lineBreak.test(after))
            cuts.push({ offset: first.start, sentence });
        // A space-separated citation between two sentences can support either.
    }
    for (const cut of cuts.reverse()) {
        const prefix = text.slice(0, cut.offset).trimEnd();
        if (prefix.trim().length <= limit)
            return {
                text: prefix,
                dropped: sentence - cut.sentence + 1,
                removedRefs: citations
                    .filter(citation => citation.start >= cut.offset)
                    .flatMap(citation => citation.refs),
            };
    }
    return undefined;
}
