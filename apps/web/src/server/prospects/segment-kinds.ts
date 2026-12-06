/**
 * Who a Prospects segment looks for. Segments look for customers: businesses
 * that would buy what the seller offers for their own use. Until 2026-11 the
 * New segment form stored every segment as distributor + retailer +
 * wholesaler, meaning "companies that would buy"; those segments read as
 * customer segments, so a run on one never rules out a real buyer for not
 * being a distributor. Any other set of kinds (a Distribution program that
 * recruits resellers, say) is what it says.
 */
import {
    CUSTOMER_KIND,
    type PartnerKind,
    type ProgramRecord,
} from "@launchstack/pipelines/distribution/types";

/** What the New segment form stored for every segment before customers were a kind. */
const FORM_DEFAULT_KINDS: ReadonlySet<PartnerKind> = new Set([
    "distributor",
    "retailer",
    "wholesaler",
]);

export function segmentKinds(program: Pick<ProgramRecord, "partnerKinds">): PartnerKind[] {
    const kinds = new Set(program.partnerKinds);
    const isFormDefault =
        kinds.size === FORM_DEFAULT_KINDS.size && [...kinds].every(k => FORM_DEFAULT_KINDS.has(k));
    return isFormDefault ? [CUSTOMER_KIND] : [...program.partnerKinds];
}
