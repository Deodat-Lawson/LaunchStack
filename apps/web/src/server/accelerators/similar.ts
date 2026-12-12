import {
    AcceleratorError,
    profileEmbeddingText,
    sharedTerms,
    type SimilarCompaniesView,
} from "@launchstack/pipelines/accelerators";
import {
    countPortfolio,
    findSimilarPortfolioCompanies,
    getCatalogueProgram,
    isSupportedAccelerator,
    listApplicationResponses,
} from "@launchstack/pipelines/accelerators/db";
import { loadOrgProfile } from "@launchstack/pipelines/proposals/db";

import type { WorkspaceContext } from "~/lib/require-workspace-context";

import { companySharedScope } from "./access";
import { profileVector } from "./embeddings";
import { isProgramId } from "./program-id";

const SIMILAR_LIMIT = 12;

/**
 * Past accepted companies most similar to the member's Core profile, each with
 * the application it published, when there is one. Applications of companies
 * outside that list are not shown: how dissimilar companies pitched is noise.
 * Reading this never starts paid matching; the profile is embedded only when it changed.
 */
export async function loadSimilarCompanies(
    member: WorkspaceContext,
    programId: string
): Promise<SimilarCompaniesView> {
    if (!isProgramId(programId) || !(await getCatalogueProgram(programId))) {
        throw new AcceleratorError("Program not found", 404, "program_not_found");
    }
    if (!(await isSupportedAccelerator(programId))) return { supported: false };

    const [profile, counts] = await Promise.all([
        loadOrgProfile(member.companyId, await companySharedScope(member.companyId)),
        countPortfolio(programId),
    ]);
    const profileText = profile ? profileEmbeddingText(profile) : "";
    if (!profileText) {
        return {
            supported: true,
            profileReady: false,
            totalCompanies: counts.companies,
            companies: [],
        };
    }

    const [nearest, responses] = await Promise.all([
        profileVector(member.companyId, profileText).then(vector =>
            findSimilarPortfolioCompanies(programId, vector, { limit: SIMILAR_LIMIT })
        ),
        listApplicationResponses(programId),
    ]);
    const applicationOf = new Map(
        responses.flatMap(response =>
            response.companyId ? [[response.companyId, response] as const] : []
        )
    );

    return {
        supported: true,
        profileReady: true,
        totalCompanies: counts.companies,
        companies: nearest.map(({ company }) => ({
            company: {
                ...company,
                website:
                    company.website && /^https?:\/\//i.test(company.website)
                        ? company.website
                        : null,
            },
            sharedTerms: sharedTerms(company, profileText),
            application: applicationOf.get(company.id) ?? null,
        })),
    };
}
