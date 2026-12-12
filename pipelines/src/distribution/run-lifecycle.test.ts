import { describe, expect, it } from "vitest";

import { cleanQuestions } from "./clarify";
import { reusableResearch } from "./run";
import { buyerBrief, clarifiedLine } from "./semantic";
import { researchInputKey, snapshotProgram, type Dossier, type ProgramRecord } from "./types";

const program: ProgramRecord = {
    id: "p",
    companyId: 1n,
    createdByUserId: "u",
    name: "Big LA tech",
    offering: "Tech companies worth $3B or more",
    categories: [],
    hsCodes: [],
    targetTerritories: [{ country: "US", region: "Los Angeles" }],
    partnerKinds: ["distributor"],
    constraints: null,
    knownPartnerDomains: [],
    customerDomains: [],
    intent: "companies",
    status: "active",
    createdAt: new Date(),
    updatedAt: null,
};

describe("a run's frozen input", () => {
    it("copies what the segment says and nothing that identifies the row", () => {
        const snap = snapshotProgram(program);
        expect(snap).toEqual({
            name: "Big LA tech",
            offering: "Tech companies worth $3B or more",
            categories: [],
            hsCodes: [],
            targetTerritories: [{ country: "US", region: "Los Angeles" }],
            partnerKinds: ["distributor"],
            constraints: null,
            knownPartnerDomains: [],
            customerDomains: [],
            intent: "companies",
        });
        // A copy: editing the segment afterwards leaves it alone.
        program.targetTerritories[0]!.region = "Austin";
        expect(snap.targetTerritories[0]!.region).toBe("Los Angeles");
        program.targetTerritories[0]!.region = "Los Angeles";
    });

    it("carries the answers given before the run into the brief", () => {
        const clarified = {
            ...program,
            clarifications: [
                { question: "Based in LA, or any office there?", answer: "Headquartered in LA" },
            ],
        };
        expect(clarifiedLine(clarified)).toBe(
            "Clarified: Based in LA, or any office there? Headquartered in LA."
        );
        expect(buyerBrief(clarified, [], null)).toContain("Headquartered in LA");
        expect(clarifiedLine({ ...program, clarifications: [] })).toBe("");
    });
});

describe("clarifying questions", () => {
    it("keeps at most two, each with real options and a suggestion among them", () => {
        const out = cleanQuestions({
            questions: [
                {
                    question: "  Based in LA,   or any office there? ",
                    options: ["Headquartered in LA", "Any LA office", "Any LA office"],
                    suggested: "Something else",
                },
                { question: "Only one option", options: ["Yes"], suggested: "Yes" },
                {
                    question: "Revenue, valuation or market value?",
                    options: ["Market value", "Revenue"],
                    suggested: "Revenue",
                },
                { question: "A third", options: ["a", "b"], suggested: "a" },
            ],
        });
        expect(out).toEqual([
            {
                id: "q1",
                question: "Based in LA, or any office there?",
                options: ["Headquartered in LA", "Any LA office"],
                suggested: "Headquartered in LA",
            },
            {
                id: "q2",
                question: "Revenue, valuation or market value?",
                options: ["Market value", "Revenue"],
                suggested: "Revenue",
            },
        ]);
    });

    it("asks nothing when the model finds nothing ambiguous", () => {
        expect(cleanQuestions({ questions: [] })).toEqual([]);
    });
});

describe("reusing research", () => {
    const dossier = { summary: "Snap Inc. makes Snapchat." } as unknown as Dossier;
    const day = 24 * 60 * 60 * 1000;
    const now = Date.UTC(2026, 10, 30);
    const options = { maxCandidates: 25, mode: "live" as const };
    const key = researchInputKey(program);
    const researched = (daysAgo: number, forKey = key) => ({
        dossier,
        researchedAt: new Date(now - daysAgo * day),
        researchedFor: forKey,
    });

    it("reuses this segment's own research from the last week, for the same input, at no cost", () => {
        const reused = reusableResearch(researched(2), { options }, key, now);
        expect(reused?.outcome).toEqual({ status: "ok", dossier, repaired: false });
        expect(reused?.usage.totalTokens).toBe(0);
    });

    it("researches again when it is older, missing, for another input, or fresh research is asked for", () => {
        expect(reusableResearch(researched(8), { options }, key, now)).toBeNull();
        expect(
            reusableResearch({ ...researched(1), researchedAt: null }, { options }, key, now)
        ).toBeNull();
        expect(
            reusableResearch({ ...researched(1), dossier: null }, { options }, key, now)
        ).toBeNull();
        expect(
            reusableResearch(
                researched(1),
                { options: { ...options, freshResearch: true } },
                key,
                now
            )
        ).toBeNull();
        const edited = researchInputKey({ ...program, offering: "Garden furniture" });
        expect(edited).not.toBe(key);
        expect(reusableResearch(researched(1), { options }, edited, now)).toBeNull();
    });

    it("never researches a company twice in one run, even when fresh research was asked for", () => {
        // A step repeated after a restart: the company was researched after the run began.
        const fresh = { options: { ...options, freshResearch: true } };
        const thisRun = { ...fresh, createdAt: new Date(now - day) };
        expect(reusableResearch(researched(0.5), thisRun, key, now)?.outcome.status).toBe("ok");
        // Researched before this run began: fresh research still means fresh.
        expect(reusableResearch(researched(2), thisRun, key, now)).toBeNull();
        // Researched in this run but for another input: not this run's research.
        const edited = researchInputKey({ ...program, offering: "Garden furniture" });
        expect(reusableResearch(researched(0.5, edited), thisRun, key, now)).toBeNull();
    });

    it("keys research by what it depends on, not by wording or order", () => {
        const answered = (answer: string) =>
            researchInputKey({
                ...program,
                clarifications: [{ question: "HQ or office?", answer }],
            });
        expect(answered("HQ in LA")).not.toBe(answered("Any LA office"));
        expect(
            researchInputKey({ ...program, offering: `  ${program.offering.toUpperCase()} ` })
        ).toBe(key);
        expect(researchInputKey({ ...program, name: "Renamed" })).toBe(key);
    });
});
