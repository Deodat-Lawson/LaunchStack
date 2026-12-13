/**
 * Who an outreach draft may write to, shared by Prospects' "Draft outreach"
 * and the Distribution outreach route.
 *
 * The address comes from a research dossier, which a prospect's own page can
 * steer, so it must be on the organisation's own domain and quoted verbatim
 * in the evidence it cites (see `chooseOutreachMailbox`). And outreach makes
 * a new campaign each time, where the email vertical's already-sent guard
 * only looks inside one campaign, so an address any campaign of this
 * workspace has sent to, or still holds for sending, is left out.
 */
import { emailsInOtherCampaigns } from "@launchstack/pipelines/email";
import { listEvidenceByIds } from "@launchstack/pipelines/distribution/db";
import { chooseOutreachMailbox } from "@launchstack/pipelines/distribution/outreach-mailbox";
import type {
    PartnerOrgRecord,
    RelationshipRecord,
} from "@launchstack/pipelines/distribution/types";

import { copy, type Copy } from "~/i18n/copy";

export type MailboxPick = { ok: true; email: string } | { ok: false; reasonCopy: Copy };

export async function pickOutreachMailbox(
    companyId: bigint,
    relationship: RelationshipRecord,
    org: PartnerOrgRecord
): Promise<MailboxPick> {
    const channels = relationship.dossier?.contactChannels ?? [];
    const ids = [...new Set(channels.flatMap(c => c.evidenceIds))];
    const evidence = await listEvidenceByIds(companyId, ids);
    // Evidence belongs to one organisation; a citation of another's is no proof.
    const quotes = new Map(
        evidence.filter(e => e.orgId === org.id).map(e => [e.id, e.quote ?? null] as const)
    );
    const pick = chooseOutreachMailbox({ domain: org.domain, channels, quotes });
    if (pick.ok) return pick;
    switch (pick.reason) {
        case "no_mailbox":
            return {
                ok: false,
                reasonCopy: copy("growth.server.outreach.noMailbox", { name: org.name }),
            };
        case "no_domain":
            return {
                ok: false,
                reasonCopy: copy("growth.server.outreach.noDomain", { name: org.name }),
            };
        case "off_domain":
            return {
                ok: false,
                reasonCopy: copy("growth.server.outreach.offDomain", {
                    name: org.name,
                    email: pick.email,
                    domain: org.domain ?? "",
                }),
            };
        case "unquoted":
            return {
                ok: false,
                reasonCopy: copy("growth.server.outreach.unquoted", {
                    name: org.name,
                    email: pick.email,
                }),
            };
    }
}

/**
 * Splits picked recipients into those still free to write to and those an
 * earlier campaign already holds (or a second company in this same draft
 * shares the address with).
 */
export async function withoutAlreadyContacted<T extends { email: string; name: string }>(
    companyId: bigint,
    picks: T[]
): Promise<{ keep: T[]; dropped: Array<{ pick: T; reasonCopy: Copy }> }> {
    const held = await emailsInOtherCampaigns(
        Number(companyId),
        picks.map(p => p.email)
    );
    const keep: T[] = [];
    const dropped: Array<{ pick: T; reasonCopy: Copy }> = [];
    const seen = new Set<string>();
    for (const pick of picks) {
        const key = pick.email.toLowerCase();
        const campaign = held.get(key);
        if (campaign !== undefined) {
            dropped.push({
                pick,
                reasonCopy: copy("growth.server.outreach.alreadyInCampaign", {
                    name: pick.name,
                    email: pick.email,
                    campaign: String(campaign),
                }),
            });
            continue;
        }
        if (seen.has(key)) {
            dropped.push({
                pick,
                reasonCopy: copy("growth.server.outreach.sharedMailbox", {
                    name: pick.name,
                    email: pick.email,
                }),
            });
            continue;
        }
        seen.add(key);
        keep.push(pick);
    }
    return { keep, dropped };
}
