/**
 * Starting a search's legs early.
 *
 * Every leg but the lexical one — the query embedding and vector search, the
 * company facts, notes, the graph — works from the query alone, while the
 * lexical leg first has to load its corpus. A search therefore builds and
 * starts those legs, then loads the corpus while they run, and only then
 * fuses: the same legs, in the same order, with the same weights as an
 * ensemble built the plain way, so the fused ranking is the same; only the
 * waiting overlaps.
 */
import type { CallbackManagerForRetrieverRun } from "@langchain/core/callbacks/manager";
import type { Document } from "@langchain/core/documents";
import { BaseRetriever } from "@langchain/core/retrievers";

import { PassageFusionRetriever, type PieceCredit } from "./fusion";

/**
 * Every leg but the lexical one, in the order the ensemble lists them, and
 * the weights for the whole ensemble (lexical first).
 */
export interface OtherLegs {
    legs: BaseRetriever[];
    weights: number[];
}

/** The other legs, already started on the query, or why they could not be built. */
export type StartedLegs = OtherLegs | { error: unknown };

/**
 * A leg whose work began before the ensemble asked for it. The ensemble
 * invokes it like any retriever and gets the result already on its way.
 *
 * The leg's own work runs without callbacks; the ensemble's invocation of
 * this wrapper is what callbacks and tracing see, under the leg's name, so a
 * search is still one trace with one run per leg (`leg.invoke` here would
 * open a separate root trace for every leg of every search).
 */
export class StartedLeg extends BaseRetriever {
    lc_namespace = ["launchstack", "retrievers", "started"];

    private readonly pending: Promise<Document[]>;

    constructor(
        private readonly leg: BaseRetriever,
        private readonly query: string
    ) {
        super();
        this.name = leg.getName();
        this.pending = leg._getRelevantDocuments(query);
        // A leg that fails before the ensemble awaits it (the corpus load
        // failed first, say) must not surface as an unhandled rejection; the
        // ensemble still sees the failure when it does await.
        this.pending.catch(() => undefined);
    }

    /** Callbacks and traces name a retriever's run from this: show the leg's. */
    get lc_id(): string[] {
        return this.leg.lc_id;
    }

    async _getRelevantDocuments(
        query: string,
        runManager?: CallbackManagerForRetrieverRun
    ): Promise<Document[]> {
        return query === this.query
            ? this.pending
            : this.leg._getRelevantDocuments(query, runManager);
    }
}

/**
 * Build and start every leg but the lexical one, so the query embedding, the
 * vector search and the facts read overlap the lexical corpus load instead
 * of following it. A leg that cannot be built is the same failure it always
 * was: `fuse` throws it and the search falls back to the lexical leg alone.
 */
export function startOtherLegs(query: string, build: () => OtherLegs): StartedLegs {
    try {
        const { legs, weights } = build();
        return { legs: legs.map(leg => new StartedLeg(leg, query)), weights };
    } catch (error) {
        return { error };
    }
}

export async function fuse(
    query: string,
    lexical: BaseRetriever,
    started: StartedLegs,
    pieceCredit?: PieceCredit
): Promise<Document[]> {
    if ("error" in started) throw started.error;
    const ensemble = new PassageFusionRetriever({
        retrievers: [lexical, ...started.legs],
        weights: started.weights,
        pieceCredit,
    });
    return ensemble.invoke(query);
}
