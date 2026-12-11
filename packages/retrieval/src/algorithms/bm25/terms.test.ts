import { describe, expect, it } from "vitest";

import { countTerm, foldText, lexicalTokens, queryTerms, termCount } from "./terms";

describe("lexicalTokens", () => {
    it("ignores case and punctuation", () => {
        expect(lexicalTokens("Board update: KEY metrics, 2026.")).toEqual([
            "board",
            "update",
            "key",
            "metrics",
            "2026",
        ]);
    });

    it("drops common words and single letters", () => {
        expect(lexicalTokens("What is the governing law of the agreement?")).toEqual([
            "governing",
            "law",
            "agreement",
        ]);
        expect(lexicalTokens("which state's or country's law governs")).toEqual([
            "state",
            "country",
            "law",
            "governs",
        ]);
    });

    it("keeps numbers whole, with the dots and commas between their digits", () => {
        expect(lexicalTokens("Section 12.3.1 sets 1,000 units at 3.5% from 2026-01-05.")).toEqual([
            "section",
            "12.3.1",
            "sets",
            "1,000",
            "units",
            "3.5",
            "2026",
            "01",
            "05",
        ]);
        expect(lexicalTokens("Signed in 2023. Then, 5 days.")).toEqual([
            "signed",
            "2023",
            "5",
            "days",
        ]);
    });

    it("cuts Chinese and Japanese into two-character pieces", () => {
        expect(lexicalTokens("合同期限为三年")).toEqual([
            "合同",
            "同期",
            "期限",
            "限为",
            "为三",
            "三年",
        ]);
        expect(lexicalTokens("iPhone手机 合 and ひらがな")).toEqual([
            "iphone",
            "手机",
            "合",
            "ひら",
            "らが",
            "がな",
        ]);
    });

    it("folds compatibility forms and keeps accents", () => {
        expect(lexicalTokens("２０２３年 ﬁnance")).toEqual(["2023", "年", "finance"]);
        expect(lexicalTokens("Café NAÏVE")).toEqual(["café", "naïve"]);
        expect(lexicalTokens("snake_case id")).toEqual(["snake_case", "id"]);
    });

    it("splits on emoji and keeps letters outside the basic plane whole", () => {
        expect(lexicalTokens("launch🚀now")).toEqual(["launch", "now"]);
        expect(lexicalTokens("𠀀𠀁 x𠀀y")).toEqual(["𠀀𠀁", "x𠀀y"]);
        expect(lexicalTokens("𝐁𝐨𝐥𝐝 text")).toEqual(["bold", "text"]);
        expect(lexicalTokens("a\ud800b")).toEqual([]);
    });

    it("folds plurals onto the singular only when asked", () => {
        const text = "policies licenses laws status class boxes";
        expect(lexicalTokens(text)).toEqual([
            "policies",
            "licenses",
            "laws",
            "status",
            "class",
            "boxes",
        ]);
        expect(lexicalTokens(text, { stem: true })).toEqual([
            "policy",
            "license",
            "law",
            "status",
            "class",
            "boxe",
        ]);
    });

    it("has nothing to say about empty or symbol-only text", () => {
        expect(lexicalTokens("")).toEqual([]);
        expect(lexicalTokens("  !!! ... 🚀 —  ")).toEqual([]);
    });
});

describe("queryTerms", () => {
    it("keeps each term once, in first-seen order", () => {
        expect(queryTerms("law LAW law, agreement; Law")).toEqual(["law", "agreement"]);
    });

    it("is empty for a question made of common words", () => {
        expect(queryTerms("What is it?")).toEqual([]);
    });
});

describe("termCount", () => {
    it("counts the terms lexicalTokens gives", () => {
        const text = "The Board met; the board's KEY metrics (2026) were 1,000.";
        expect(termCount(text)).toBe(lexicalTokens(text).length);
    });
});

describe("countTerm", () => {
    it("matches whole words only", () => {
        const s = foldText("Lawyer, outlaw: LAW. Laws and law-making.");
        expect(countTerm(s, "law")).toBe(2);
        expect(countTerm(s, "law", { stem: true })).toBe(3);
        expect(countTerm(s, "lawyer")).toBe(1);
        expect(countTerm(s, "aw")).toBe(0);
    });

    it("finds a plural whose singular is not its prefix", () => {
        const s = foldText("Two policies and one policy; police are not a policy.");
        expect(countTerm(s, "policy", { stem: true })).toBe(3);
        expect(countTerm(s, "policy")).toBe(2);
    });

    it("does not match part of a number", () => {
        const s = foldText("Clause 12.3.1 and clause 3.1, then 3.1.");
        expect(countTerm(s, "3.1")).toBe(2);
        expect(countTerm(s, "12.3")).toBe(0);
        expect(countTerm(s, "12.3.1")).toBe(1);
    });

    it("counts overlapping two-character pieces and lone characters", () => {
        expect(countTerm(foldText("哈哈哈"), "哈哈")).toBe(2);
        expect(countTerm(foldText("合 x 合同"), "合")).toBe(1);
    });

    /**
     * The lexical leg ranks by scanning for each query term; its term
     * frequencies must be what cutting the text into words gives. Random text
     * from a vocabulary of the hard cases checks that for every term.
     */
    it("agrees with lexicalTokens on random text", () => {
        let state = 2026;
        const next = () => {
            state = (state * 1103515245 + 12345) % 2147483648;
            return state / 2147483648;
        };
        const pieces = [
            "law",
            "Laws",
            "lawyer",
            "LAW",
            "outlaw",
            "policy",
            "policies",
            "Police",
            "license",
            "licenses",
            "status",
            "class",
            "the",
            "of",
            "a",
            "s",
            "12.3.1",
            "3.1",
            "1,000",
            "2026",
            "3.5%",
            "v2.0",
            "合同",
            "期限",
            "哈哈哈",
            "合",
            "ひらがな",
            "２０２３",
            "ﬁnance",
            "café",
            "naïve",
            "snake_case",
            "state's",
            "x",
            "Q3",
            "e-mail",
            "...",
            ",",
            ".",
            "!",
            "—",
            "(",
            ")",
            "🚀",
            "𠀀",
            "𝐁old",
            "\ud800",
        ];
        const seps = [" ", "", "  ", "\n", ", ", ". ", "-", "/", "'"];
        for (let round = 0; round < 400; round++) {
            let text = "";
            const n = 1 + Math.floor(next() * 30);
            for (let i = 0; i < n; i++) {
                text += pieces[Math.floor(next() * pieces.length)]!;
                text += seps[Math.floor(next() * seps.length)]!;
            }
            for (const stem of [false, true]) {
                const options = { stem };
                const tokens = lexicalTokens(text, options);
                const folded = foldText(text);
                const terms = new Set([...tokens, "law", "policy", "3.1", "12.3", "合同", "zzz"]);
                for (const term of terms) {
                    const expected = tokens.filter(t => t === term).length;
                    expect([text, term, stem, countTerm(folded, term, options)]).toEqual([
                        text,
                        term,
                        stem,
                        expected,
                    ]);
                }
            }
        }
    });
});
