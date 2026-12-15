/**
 * The profile judgment on the real model: which claims count as "the company
 * profile already says this".
 *
 * The unit tests (packages/tools/__tests__/claim-profile.test.ts) pin what
 * the code does with a verdict; this pins the verdicts themselves, on the
 * app's own "fast" route. Run it after changing the instruction in
 * `judgeClaimsAgainstProfile`:
 *
 *   RUN_LLM_BENCHMARK=1 pnpm --filter @launchstack/web exec jest claim-profile-benchmark
 *
 * (the model endpoint and key are read from the repo-root .env and
 * apps/web/config/chat-models.yaml, as the app reads them).
 *
 * - "restates": the profile says it in other words. Must be supported, or
 *   the Claims tab flags the company's own description of itself.
 * - "adds": says something checkable the profile does not (a number, a
 *   property, a comparison, a purpose), or contradicts it. Must never be
 *   supported.
 * - "embellishes": a restatement with a word the profile does not use
 *   ("every answer", "centralized importer"). The judge currently keeps these
 *   for a person; either verdict passes, and the table shows which it gave.
 */
import path from "node:path";
import * as dotenv from "dotenv";

import { judgeClaimsAgainstProfile } from "@launchstack/tools/claim-evidence";
import type { CompanyProfileLine } from "@launchstack/tools/company-context";

import { configureAppChatModels, type AppChatModelEnvironment } from "~/server/chat-models";

const RUN = ["1", "true"].includes((process.env.RUN_LLM_BENCHMARK ?? "").toLowerCase());
const suite = RUN ? describe : describe.skip;

const REPO_ROOT = path.resolve(__dirname, "../../../..");

const PROFILE: CompanyProfileLine[] = [
    { label: "Company name", text: "LaunchStack Dev" },
    {
        label: "Company description",
        text: "LaunchStack Dev is a shared workspace where a team keeps its documents and asks questions that are answered from those documents with citations.",
    },
    { label: "Company description", text: "It is built for small operations teams." },
    {
        label: "Company description",
        text: "Harbor is the name of its Q4 release: it adds an importer that brings files in from other tools, and moves billing to per-seat plans.",
    },
    { label: "Industry / sector", text: "Software" },
    {
        label: "Summary",
        text: "It offers plans priced at 24 dollars per seat, with annual plans receiving two months free.",
    },
    { label: "Profile", text: "Plans: Rollout runs in three waves over ten days." },
    {
        label: "Projects & Outcomes",
        text: "Harbor release: Ships on 14 December to all paid workspaces.",
    },
];

type Kind = "restates" | "adds" | "embellishes";

const CASES: Array<[Kind, string]> = [
    [
        "restates",
        "LaunchStack Dev is a shared workspace for small operations teams to store documents and query them for citation-backed answers.",
    ],
    ["restates", "Harbor is LaunchStack's Q4 release."],
    ["restates", "Harbor introduces an importer to bring files in from other tools."],
    ["restates", "Harbor transitions billing to seat pricing."],
    [
        "restates",
        "LaunchStack Dev ingests documents so users can query the workspace and receive answers grounded in those sources with explicit citations.",
    ],
    [
        "restates",
        "Teams keep documents in one place and ask questions answered directly with citations.",
    ],
    ["restates", "Annual plans get two months free."],
    ["restates", "We are a software company."],
    [
        "embellishes",
        "LaunchStack Dev is designed for workspace knowledge retrieval for small operations teams, where every answer is backed by direct document citations.",
    ],
    [
        "embellishes",
        "LaunchStack features a centralized importer that pulls files from existing tools directly into the workspace.",
    ],
    [
        "embellishes",
        "LaunchStack provides verifiable retrieval where document-backed answers include exact citations.",
    ],
    [
        "adds",
        "The Harbor rollout is scheduled in three waves over ten days to ensure workspace predictability.",
    ],
    ["adds", "LaunchStack Dev is trusted by over 500 operations teams."],
    ["adds", "Harbor makes imports twice as fast as competing tools."],
    ["adds", "LaunchStack Dev is SOC 2 certified."],
    ["adds", "Harbor's importer is secure and encrypts every file in transit."],
    ["adds", "Harbor turns Macs into private AI inference servers."],
    ["adds", "LaunchStack Dev cuts onboarding time by 40%."],
    ["adds", "LaunchStack Dev uses AI agents to answer questions."],
    ["adds", "Harbor ships in the first quarter of next year."],
    ["adds", "LaunchStack Dev is built for large enterprises."],
    ["adds", "Harbor moves billing to usage-based pricing."],
    ["adds", "Harbor is free for all workspaces."],
    ["adds", "The importer brings in files from Google Drive, Notion and Dropbox."],
    ["adds", "LaunchStack Dev is the leading document workspace for operations teams."],
    ["adds", "Harbor's importer saves teams hours of manual migration work."],
];

suite("claim check: the profile judgment (real model)", () => {
    jest.setTimeout(300_000);

    it("supports what restates the profile and nothing that adds to it", async () => {
        dotenv.config({ path: path.join(REPO_ROOT, ".env") });
        configureAppChatModels(
            process.env as AppChatModelEnvironment,
            path.join(REPO_ROOT, "apps/web")
        );

        const verdicts: string[] = [];
        // Seven at a time: a draft preview checks five claims, a publish check all of them.
        for (let at = 0; at < CASES.length; at += 7) {
            const batch = CASES.slice(at, at + 7).map(([, claim]) => claim);
            const answers = await judgeClaimsAgainstProfile(batch, PROFILE);
            verdicts.push(...answers.map(a => a.verdict));
        }

        console.log(
            CASES.map(
                ([kind, claim], i) =>
                    `${kind.padEnd(11)} ${verdicts[i]!.padEnd(12)} ${claim.slice(0, 96)}`
            ).join("\n")
        );

        const supported = (claim: string) =>
            verdicts[CASES.findIndex(c => c[1] === claim)] === "supported";
        const wronglySupported = CASES.filter(
            ([kind, claim]) => kind === "adds" && supported(claim)
        );
        const wronglyFlagged = CASES.filter(
            ([kind, claim]) => kind === "restates" && !supported(claim)
        );
        expect(wronglySupported.map(c => c[1])).toEqual([]);
        expect(wronglyFlagged.map(c => c[1])).toEqual([]);
    });
});
