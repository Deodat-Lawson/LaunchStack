import {
    PORTFOLIO_TOP_MATCHES,
    profileEmbeddingEvidenceIds,
    profileEmbeddingText,
    sharedTerms,
    type PortfolioEvidenceLookup,
} from "@launchstack/pipelines/accelerators";
import {
    findSimilarPortfolioCompanies,
    hasSupportedAccelerator,
    isSupportedAccelerator,
} from "@launchstack/pipelines/accelerators/db";
import type { OrgProfile } from "@launchstack/pipelines/proposals";

import { profileVector } from "./embeddings";

/**
 * Portfolio evidence for fit scoring (rubric fit-v2): the same nearest-past-company
 * search the Program page shows, on the company's stored profile vector (read at most
 * once per batch, and embedded only when the profile changed).
 */
export function portfolioEvidenceFor(
    companyId: bigint,
    profile: OrgProfile
): PortfolioEvidenceLookup {
    const profileText = profileEmbeddingText(profile);
    const companyEvidenceIds = profileEmbeddingEvidenceIds(profile);
    let vector: Promise<number[]> | null = null;
    return async programId => {
        if (!(await isSupportedAccelerator(programId))) return { supported: false };
        if (!profileText) return { supported: true, matches: [], companyEvidenceIds };
        vector ??= profileVector(companyId, profileText);
        const nearest = await findSimilarPortfolioCompanies(programId, await vector, {
            limit: PORTFOLIO_TOP_MATCHES,
        });
        return {
            supported: true,
            companyEvidenceIds,
            matches: nearest.map(({ company, similarity }) => ({
                companyId: company.id,
                name: company.name,
                batch: company.batch,
                similarity: Math.max(-1, Math.min(1, Number(similarity))),
                sharedTerms: sharedTerms(company, profileText),
            })),
        };
    };
}

/**
 * Embeds the profile once, before a run's batches each look it up: they run in
 * parallel, often on different workers, and would otherwise each pay for the same
 * vector. Skipped when no chosen Program has past companies to compare with. Best
 * effort: a batch that still finds no vector embeds it (and fails cleanly) itself.
 */
export async function warmProfileVector(
    companyId: bigint,
    profile: OrgProfile,
    programIds: readonly string[]
): Promise<void> {
    const profileText = profileEmbeddingText(profile);
    if (!profileText) return;
    try {
        if (!(await hasSupportedAccelerator(programIds))) return;
        await profileVector(companyId, profileText);
    } catch (error) {
        console.warn(
            "[accelerators] could not embed the profile before scoring; batches will try:",
            error instanceof Error ? error.message : error
        );
    }
}
