/** Pre-migration Grants render dependency selection for the compatibility suite. */
import type { SectionRecord } from "@launchstack/pipelines/proposals/types";
import { canPublishSources } from "~/server/services/source-publication";
export const PROPOSALS_EXPORT_CATEGORY = "Proposals";

export async function canExportApplication(input: {
    companyId: bigint;
    userId: string;
    creationKey: string;
    requestDocumentId: number | null;
    sections: readonly SectionRecord[];
}): Promise<boolean> {
    const sourceIds = new Set<number>();
    const addSource = (id: number | null): boolean => {
        if (id === null || !Number.isSafeInteger(id) || id <= 0) return false;
        sourceIds.add(id);
        return true;
    };
    // Request-derived summaries, questions and checklist text are rendered too.
    if (input.requestDocumentId !== null && !addSource(input.requestDocumentId)) return false;
    for (const section of input.sections) {
        if (!section.draft?.trim()) continue;
        const meta = section.draftMeta;
        // Generation can use uncited retrieval, profile and library inputs.
        // A legacy model answer with no complete dependency list is not proven
        // safe to publish. Manual answers need no fabricated model provenance.
        if (
            meta?.sourceDocumentIds === undefined &&
            (meta?.modelId ||
                meta?.promptVersion ||
                meta?.draftedAt ||
                (meta?.libraryItemIds?.length ?? 0) > 0)
        )
            return false;
        for (const id of meta?.sourceDocumentIds ?? []) {
            if (!addSource(id)) return false;
        }
        for (const n of section.draftMeta?.cites ?? []) {
            // Match renderApplicationMarkdown: an unresolved citation is not
            // rendered; uncited evidence and unwritten sections are omitted.
            const evidence = section.draftMeta?.evidence.find(item => item.n === n);
            if (!evidence) continue;
            if (!addSource(evidence.documentId)) return false;
        }
    }

    return canPublishSources({
        ...input,
        category: PROPOSALS_EXPORT_CATEGORY,
        sourceDocumentIds: [...sourceIds],
    });
}
