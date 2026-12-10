/**
 * E2E harness for the Vantage v2 task agent (durability review harness; copy into apps/worker/e2e-scratch/ to run).
 *
 * Runs the real executeVantageTask loop with the real configured task model
 * (LangChain agent port -> OpenAI-compatible transport -> provider retry) over
 * HTTP against the fake model, one scenario per marker. The durable parts
 * (claim, lease, journal, commit) are replaced by in-memory ports that record
 * what the loop asked of them.
 *
 *   tsx e2e-scratch/vantage-agent.ts <name> '<rules-json>' [leaseSeconds]
 */
import { executeVantageTask, type TaskExecutionClaim } from "~/server/vantage/v2/execute";
import { createVantageTaskModel } from "~/server/vantage/v2/task-model";

const FAKE = process.env.FAKE_CONTROL ?? "http://127.0.0.1:8091";

async function main() {
    const [name = "valid", rulesJson = "[]", leaseArg = "180"] = process.argv.slice(2);
    const marker = `E2E-v2-${name}-${Date.now()}`;
    const rules = (JSON.parse(rulesJson) as Record<string, unknown>[]).map(rule => ({
        ...rule,
        match: { ...((rule.match as object) ?? {}), text: marker },
    }));
    if (rules.length) {
        await fetch(`${FAKE}/__rules`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ rules }),
        });
    }

    const refs = ["brief:finding-1", "brief:finding-2", "excerpt:doc-7#p3"];
    const started = Date.now();
    const claim: TaskExecutionClaim = {
        taskId: "1",
        planId: "1",
        reviewId: "1",
        companyId: "1",
        ownerId: "e2e-owner",
        claimToken: "claim-" + marker,
        attemptId: "attempt-1",
        planVersion: 1,
        planHash: "hash",
        deadlineAt: started + Number(leaseArg) * 1000,
        instructions: `Summarise what customers said about pricing this week and list open questions. Internal marker ${marker}.`,
        personaRole: "Customer research analyst",
    };

    const events: string[] = [];
    let attempts = 0;
    let committed: unknown = null;
    let failed: string | null = null;
    let asked: string | null = null;
    const outcome = await executeVantageTask(claim, {
        authorize: async () => {},
        refs,
        readBrief: async () => ({
            title: "Weekly review",
            findings: [
                { ref: refs[0], text: "Three customers said the Pro tier is too expensive." },
                { ref: refs[1], text: "Two prospects asked for annual billing." },
            ],
        }),
        readExcerpt: async (_c, ref) =>
            ref === refs[2]
                ? "Interview 7, p3: 'We would pay for exports, not for seats.'"
                : `Excerpt for ${ref}`,
        model: (turn, retry) => {
            events.push(`model turn ${turn}`);
            return createVantageTaskModel(claim.deadlineAt, retry);
        },
        beforeAttempt: async info => {
            attempts += 1;
            events.push(`attempt ${attempts} (${JSON.stringify(info).slice(0, 80)})`);
            return async (outcome: { statusClass?: string; httpStatus?: number | null }) => {
                events.push(`settled ${outcome.statusClass ?? "?"} ${outcome.httpStatus ?? ""}`);
            };
        },
        commit: async (_c, result) => {
            committed = result;
        },
        fail: async (_c, code) => {
            failed = code;
        },
        askOwner: async (_c, question) => {
            asked = question;
        },
    });

    const log = (await (await fetch(`${FAKE}/__log`)).json()) as {
        marker: string | null;
        mode: string;
        kind: string;
    }[];
    const calls = log.filter(entry => entry.kind === "chat" && entry.marker === marker);
    const modes: Record<string, number> = {};
    for (const call of calls) modes[call.mode] = (modes[call.mode] ?? 0) + 1;
    console.log(
        JSON.stringify({
            name,
            outcome,
            seconds: Math.round((Date.now() - started) / 100) / 10,
            modelCalls: calls.length,
            modes,
            journalAttempts: attempts,
            committed: committed
                ? {
                      summary: String((committed as { summary: string }).summary).slice(0, 160),
                      claims: (committed as { claims: unknown[] }).claims.length,
                      refs: [
                          ...new Set(
                              (committed as { claims: { refs: string[] }[] }).claims.flatMap(
                                  claim => claim.refs
                              )
                          ),
                      ],
                  }
                : null,
            failed,
            asked,
            events: events.slice(0, 24),
        })
    );
}

main().then(
    () => process.exit(0),
    error => {
        console.error(error);
        process.exit(1);
    }
);
