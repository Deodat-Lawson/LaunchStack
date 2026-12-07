import { EnsembleRetriever } from "langchain/retrievers/ensemble";
import { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import { Document } from "@langchain/core/documents";
import { BaseRetriever } from "@langchain/core/retrievers";
import { describe, expect, it } from "vitest";

import { StartedLeg, fuse, startOtherLegs } from "./started-legs";

/** A leg that answers from a fixed list after a delay, counting its runs. */
class FakeLeg extends BaseRetriever {
    lc_namespace = ["test", "fake"];
    runs = 0;

    constructor(
        private readonly answers: string[],
        private readonly delayMs = 0,
        private readonly failWith?: Error
    ) {
        super();
    }

    static lc_name() {
        return "FakeLeg";
    }

    async _getRelevantDocuments(): Promise<Document[]> {
        this.runs++;
        await new Promise(resolve => setTimeout(resolve, this.delayMs));
        if (this.failWith) throw this.failWith;
        return this.answers.map(text => new Document({ pageContent: text, metadata: {} }));
    }
}

describe("started legs", () => {
    it("start working when started, before the ensemble asks", () => {
        const vector = new FakeLeg(["v"]);
        const facts = new FakeLeg(["f"]);
        const started = startOtherLegs("query", () => ({
            legs: [vector, facts],
            weights: [0.4, 0.6, 0.2],
        }));
        expect("legs" in started).toBe(true);
        expect(vector.runs).toBe(1);
        expect(facts.runs).toBe(1);
    });

    it("fuse to the same ranking as the plain ensemble, each leg run once", async () => {
        const lexical = new FakeLeg(["a", "b", "c", "d"]);
        const answers = { vector: ["c", "e", "a"], facts: ["f", "a"] };
        const plain = await new EnsembleRetriever({
            retrievers: [lexical, new FakeLeg(answers.vector), new FakeLeg(answers.facts)],
            weights: [0.4, 0.6, 0.2],
        }).invoke("query");

        const vector = new FakeLeg(answers.vector, 20);
        const facts = new FakeLeg(answers.facts, 5);
        const started = startOtherLegs("query", () => ({
            legs: [vector, facts],
            weights: [0.4, 0.6, 0.2],
        }));
        const fused = await fuse("query", lexical, started);

        expect(fused).toEqual(plain);
        expect(vector.runs).toBe(1);
        expect(facts.runs).toBe(1);
    });

    it("keep a search to one trace: legs report as children of the ensemble run", async () => {
        const runs: Array<{ name: string; parent?: string; id: string }> = [];
        class Recorder extends BaseCallbackHandler {
            name = "recorder";
            handleRetrieverStart(
                retriever: { id: string[] },
                _query: string,
                runId: string,
                parentRunId?: string,
                _tags?: string[],
                _metadata?: Record<string, unknown>,
                name?: string
            ) {
                runs.push({
                    name: name ?? retriever.id.at(-1) ?? "",
                    parent: parentRunId,
                    id: runId,
                });
            }
        }
        const vector = new FakeLeg(["v"]);
        const started = startOtherLegs("query", () => ({ legs: [vector], weights: [0.5, 0.5] }));
        if ("error" in started) throw started.error;
        await new EnsembleRetriever({
            retrievers: [new FakeLeg(["l"]), ...started.legs],
            weights: started.weights,
        }).invoke("query", { callbacks: [new Recorder()] });

        const roots = runs.filter(r => !r.parent);
        expect(roots).toHaveLength(1);
        expect(runs.filter(r => r.parent === roots[0]!.id).map(r => r.name)).toEqual([
            "FakeLeg",
            "FakeLeg",
        ]);
    });

    it("turn a leg that cannot be built into the search's failure", async () => {
        const started = startOtherLegs("query", () => {
            throw new Error("no embedder configured");
        });
        await expect(fuse("query", new FakeLeg(["l"]), started)).rejects.toThrow(
            "no embedder configured"
        );
    });

    // Vitest fails the run on any unhandled rejection, so a leg whose failure
    // went unheld while the corpus loaded would fail this file.
    it("hold a leg's failure for the ensemble, never as an unhandled rejection", async () => {
        const failing = new FakeLeg([], 0, new Error("vector search failed"));
        const started = startOtherLegs("query", () => ({
            legs: [failing],
            weights: [0.5, 0.5],
        }));
        // The lexical corpus load takes a while; the leg fails meanwhile.
        await new Promise(resolve => setTimeout(resolve, 20));
        await expect(fuse("query", new FakeLeg(["l"]), started)).rejects.toThrow(
            "vector search failed"
        );
        await new Promise(resolve => setTimeout(resolve, 0));
    });

    it("run the leg afresh for a different query", async () => {
        const vector = new FakeLeg(["v"]);
        const leg = new StartedLeg(vector, "first");
        await leg.invoke("first");
        expect(vector.runs).toBe(1);
        await leg.invoke("second");
        expect(vector.runs).toBe(2);
    });
});
