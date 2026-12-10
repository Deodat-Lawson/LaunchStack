/**
 * Probe (durability review harness; copy into apps/worker/e2e-scratch/ to run): how many provider calls does the
 * shared invokeStructured path make when the reply is deterministically bad?
 *
 *   tsx e2e-scratch/structured-retry-probe.ts <mode> [route]
 */
import { invokeStructured } from "@launchstack/llm";
import { z } from "zod";
import { resolveConfiguredChatModel } from "~/lib/models";

const FAKE = process.env.FAKE_CONTROL ?? "http://127.0.0.1:8092";

async function main() {
    const [mode = "valid", route = "fast"] = process.argv.slice(2);
    const marker = `E2E-probe-${mode}-${route}-${Date.now()}`;
    await fetch(`${FAKE}/__rules`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rules: [{ mode, match: { text: marker } }] }),
    });
    const resolved = resolveConfiguredChatModel({ route: route as "fast" });
    const started = Date.now();
    let outcome: string;
    try {
        const result = await invokeStructured(
            resolved,
            z.object({ answer: z.string(), confidence: z.number().min(0).max(1) }).strict(),
            [["human", `Answer briefly. ${marker}`]],
            { name: "probe" }
        );
        outcome = "ok " + JSON.stringify(result).slice(0, 60);
    } catch (error) {
        outcome = `${(error as Error).name}: ${String((error as Error).message).slice(0, 90)}`;
    }
    const log = (await (await fetch(`${FAKE}/__log`)).json()) as { marker: string | null }[];
    console.log(
        JSON.stringify({
            mode,
            route,
            modelId: resolved.modelId,
            calls: log.filter(entry => entry.marker === marker).length,
            seconds: Math.round((Date.now() - started) / 100) / 10,
            outcome,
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
