// POST /api/distribution/outreach — { programId, relationshipIds, goal? }
//
// Hands selected relationships to the email vertical as ONE campaign:
// recipients are the mailboxes recorded in each dossier that are on the
// organisation's own domain and quoted on a page that was read, the
// template is generated with brand voice, and nothing is sent — approval and
// dispatch stay in the email vertical (design §4.2 "Outreach"). Checks that
// keep an existing partner or a repeat out: program exclusions, engaged-stage
// exclusion, addresses another campaign already sent to or holds, the email
// vertical's suppression list, and its human approval gate.
import type { NextRequest } from "next/server";
import { z } from "zod";

import { prepareEmailCampaign, type Recipient } from "@launchstack/pipelines/email";
import {
    addEvent,
    getOrg,
    getProgram,
    getRelationship,
    listExclusions,
} from "@launchstack/pipelines/distribution/db";
import { withRateLimit } from "~/lib/rate-limit-middleware";
import { copy, type Copy } from "~/i18n/copy";
import { localeOfRequest, requestTranslator } from "~/i18n/server";
import { englishCopy } from "~/i18n/translate";
import { requireWorkspaceContext } from "~/lib/require-workspace-context";
import { refuseAtAiAllowance } from "~/server/ai-usage/refusal";
import { withWorkspaceChatModels } from "~/server/workspace-models/scope";
import { error, json, readJsonBody } from "~/server/distribution/http";
import { distributionRouteError } from "~/server/distribution/stage-errors";
import {
    pickOutreachMailbox,
    withoutAlreadyContacted,
} from "~/server/prospects/outreach-recipients";

const api = (request: Request) => requestTranslator(request, "errors.api");
const growth = (request: Request) => requestTranslator(request, "growth.server.errors");

const OutreachSchema = z.object({
    programId: z.string().min(1),
    relationshipIds: z.array(z.string().min(1)).min(1).max(50),
    goal: z.string().max(1000).optional(),
});

export async function POST(request: NextRequest) {
    const ctx = await requireWorkspaceContext();
    if (!ctx.success) return ctx.response;
    const aiUse = { feature: "distribution", userId: ctx.data.authUserId } as const;
    const refused = await refuseAtAiAllowance(
        ctx.data.companyId,
        aiUse.userId,
        localeOfRequest(request)
    );
    if (refused) return refused;
    // The campaign is drafted with the workspace's own models if it brought them.
    return withWorkspaceChatModels(ctx.data.companyId, aiUse, () =>
        withRateLimit(
            request,
            {
                maxRequests: 10,
                windowMs: 15 * 60 * 1000,
                keyGenerator: () => `distribution-outreach:${ctx.data.authUserId}`,
            },
            async () => {
                try {
                    const parsed = OutreachSchema.safeParse(await readJsonBody(request));
                    if (!parsed.success)
                        return error(api(request)("validationFailed"), 400, {
                            details: parsed.error.flatten(),
                        });
                    const companyId = ctx.data.companyId;
                    const program = await getProgram(parsed.data.programId, companyId);
                    if (!program) return error(growth(request)("programNotFound"), 404);
                    const exclusions = await listExclusions(companyId, program.id);
                    const excludedDomains = new Set(exclusions.domains);

                    const recipients: Recipient[] = [];
                    const included: string[] = [];
                    const picks: Array<{
                        relationshipId: string;
                        email: string;
                        name: string;
                        recipient: Recipient;
                    }> = [];
                    const skipped: Array<{
                        relationshipId: string;
                        reason: string;
                        reasonCopy: Copy;
                    }> = [];
                    const skip = (relationshipId: string, reasonCopy: Copy) =>
                        skipped.push({
                            relationshipId,
                            reason: englishCopy(reasonCopy),
                            reasonCopy,
                        });
                    for (const relationshipId of parsed.data.relationshipIds) {
                        const relationship = await getRelationship(relationshipId, companyId);
                        if (!relationship || relationship.programId !== program.id) {
                            skip(relationshipId, copy("growth.server.outreach.notInProgram"));
                            continue;
                        }
                        if (relationship.stage === "won" || relationship.stage === "lost") {
                            skip(
                                relationshipId,
                                copy("growth.server.outreach.stageIs", {
                                    stage: relationship.stage,
                                })
                            );
                            continue;
                        }
                        const org = await getOrg(relationship.orgId, companyId);
                        if (!org) {
                            skip(relationshipId, copy("growth.server.outreach.orgMissing"));
                            continue;
                        }
                        if (org.domain && excludedDomains.has(org.domain)) {
                            skip(relationshipId, copy("growth.server.outreach.existingPartner"));
                            continue;
                        }
                        const mailbox = await pickOutreachMailbox(companyId, relationship, org);
                        if (!mailbox.ok) {
                            skip(relationshipId, mailbox.reasonCopy);
                            continue;
                        }
                        picks.push({
                            relationshipId,
                            email: mailbox.email,
                            name: org.name,
                            recipient: {
                                email: mailbox.email,
                                name: null,
                                company: org.name,
                                contextNotes: relationship.dossier?.summary ?? null,
                                vars: {
                                    partner_kind: relationship.kind,
                                    territory: relationship.territory?.country ?? "",
                                },
                            },
                        });
                    }
                    const free = await withoutAlreadyContacted(companyId, picks);
                    for (const { pick, reasonCopy } of free.dropped)
                        skip(pick.relationshipId, reasonCopy);
                    for (const pick of free.keep) {
                        recipients.push(pick.recipient);
                        included.push(pick.relationshipId);
                    }
                    if (recipients.length === 0)
                        return error(growth(request)("noEligibleRecipients"), 422, { skipped });

                    const prepared = await prepareEmailCampaign({
                        companyId: Number(companyId),
                        name: `Distribution outreach — ${program.name} — ${new Date().toISOString().slice(0, 10)}`,
                        goal:
                            parsed.data.goal ??
                            `Introduce ${program.offering.slice(0, 200)} to a prospective ${program.partnerKinds.join("/")} and ask for a first conversation about carrying it in their territory.`,
                        recipients,
                        actorUserId: Number.isFinite(Number(ctx.data.userPk))
                            ? Number(ctx.data.userPk)
                            : null,
                    });
                    for (const relationshipId of included) {
                        await addEvent({
                            companyId,
                            relationshipId,
                            type: "note",
                            payload: {
                                text: `Outreach campaign #${prepared.campaign.id} drafted (awaiting approval in Email).`,
                                campaignId: prepared.campaign.id,
                            },
                            actorUserId: ctx.data.authUserId,
                            ref: String(prepared.campaign.id),
                        });
                    }
                    return json(
                        {
                            campaignId: prepared.campaign.id,
                            status: prepared.campaign.status,
                            included,
                            skipped,
                        },
                        201
                    );
                } catch (err) {
                    return distributionRouteError("POST outreach", err, request);
                }
            }
        )
    );
}
