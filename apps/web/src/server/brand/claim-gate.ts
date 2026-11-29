/**
 * The claim gate: a campaign post whose claims neither the company's documents
 * nor its own profile back does not go out as the company until a person says
 * so.
 *
 * The generator's claim check used to end in a percentage that read like
 * verification and stopped nothing. Now every claim carries a verdict
 * (claim-evidence: supported / contradicted / unsupported / unchecked), and
 * the routes that publish or schedule a campaign post call this first. A
 * claim the company profile states (its description, industry, profile
 * facts) is backed: the generator writes from that profile, and a post that
 * restates it is not asked about. The text is checked as it will be posted — after the member's edits — so a
 * claim added in the editor is caught too. A check that cannot run blocks
 * the same way: unknown is not clean.
 *
 * The member can still post: the route takes `acknowledgeUnsupportedClaims`
 * after the screen has shown them what is unbacked.
 */
import {
    checkClaimSources,
    claimNeedsReview,
    type ClaimSourceKind,
    type ClaimSupport,
} from "@launchstack/tools/claim-evidence";

import { withWorkspaceChatModels } from "~/server/workspace-models/scope";

export interface ClaimGateClaim {
    claim: string;
    support: ClaimSupport;
    reason: string | null;
    /** What the verdict rests on: a document or the company profile; null when nothing was found. */
    source: ClaimSourceKind | null;
    sourceDoc: string | null;
}

export interface ClaimGateBlock {
    code: "unsupported_claims";
    /** The check could not run at all. */
    unavailable: boolean;
    claims: ClaimGateClaim[];
}

/** Null when every claim in `body` is backed by the workspace's documents or its company profile. */
export async function claimGate(
    companyId: bigint,
    userId: string,
    body: string
): Promise<ClaimGateBlock | null> {
    let result;
    // Counted as the person's, never refused: an allowance must not read as
    // "the check could not run" on a post they are publishing.
    const aiUse = { feature: "marketing", userId, enforce: false } as const;
    try {
        result = await withWorkspaceChatModels(companyId, aiUse, () =>
            checkClaimSources({ companyId: Number(companyId), message: body, maxClaims: null })
        );
    } catch (error) {
        console.warn("[brand] claim check failed before posting:", error);
        return { code: "unsupported_claims", unavailable: true, claims: [] };
    }
    const review = result.claims.filter(claimNeedsReview);
    const incomplete =
        result.unavailable === true || result.totalClaimsFound > result.claims.length;
    if (review.length === 0 && !incomplete) return null;
    return {
        code: "unsupported_claims",
        unavailable: incomplete,
        claims: review.map(c => ({
            claim: c.claim,
            support: c.support,
            reason: c.reason ?? null,
            source: c.match ? (c.match.source ?? "document") : null,
            sourceDoc: c.match?.sourceDoc ?? null,
        })),
    };
}

export const CLAIM_GATE_MESSAGE =
    "Some claims in this post aren't backed by your documents or company profile. Review them, or confirm to post anyway.";
