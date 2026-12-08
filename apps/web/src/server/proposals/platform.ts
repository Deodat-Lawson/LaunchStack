import { and, asc, count, desc, eq, ilike, inArray } from "drizzle-orm";
import { z } from "zod";
import { profileView, getProfileRow } from "@launchstack/pipelines/company-metadata";
import type { RagSearchResult } from "@launchstack/retrieval/types";
import { retrieveCompanySnippets } from "@launchstack/retrieval/tools/grounded-retrieval";
import { document, documentContextChunks } from "@launchstack/store/schema";
import { describeGrantSources, findGrants } from "@launchstack/tools/grant-search";
import { fetchReadable } from "@launchstack/tools/web-research";
import { scopedDocumentWhere } from "~/lib/authz/scope";
import { hasTokens } from "~/lib/credits";
import { resolveMemberContext } from "~/lib/require-workspace-context";
import { uploadFile } from "~/lib/storage";
import { assertWithinAiAllowance } from "~/server/ai-usage/refusal";
import { isBuilding } from "~/server/company-profile/adapter";
import { isMeteringEnforced } from "~/server/deployment";
import { db } from "~/server/db";
import { processDocumentUpload } from "~/server/services/document-upload";
import { canPublishSources } from "~/server/services/source-publication";
import { structuredCall } from "./model-call";
import { GrantsAdapterError, withEffectReceipt } from "./effect-receipt";

const envelope = z.object({
    actor: z.object({
        orgId: z.string().regex(/^\d+$/),
        userId: z.string().min(1),
        runId: z.string().optional(),
        stepId: z.string().optional(),
        leaseToken: z.string().optional(),
    }),
    operation: z.string(),
    payload: z.record(z.unknown()),
});
const ids = z.array(z.number().int().positive());
// A profile fact without a stored document cannot be a Grants source.
function documentBacked(hit: RagSearchResult): boolean {
    const id = Number(hit.metadata.documentId ?? hit.documentId);
    return Number.isSafeInteger(id) && id > 0;
}

export async function platformCall(
    raw: unknown,
    scoped: <T>(org: bigint, writer: string, work: () => Promise<T>) => Promise<T>
) {
    const { actor, operation, payload } = envelope.parse(raw);
    const org = BigInt(actor.orgId);
    const member = await resolveMemberContext(actor.userId, org);
    if (!member) throw new GrantsAdapterError(403, "Workspace membership required");
    if (operation === "member") return { role: member.role, permissions: [...member.permissions] };
    if (operation === "preflight") {
        await assertWithinAiAllowance(org, actor.userId);
        const credits = z.number().int().nonnegative().parse(payload.credits);
        if (isMeteringEnforced() && !(await hasTokens(org, credits)))
            throw new GrantsAdapterError(402, "Not enough credits to start this run", {
                errorKey: "notEnoughCredits",
                code: "insufficient_credits",
            });
        return { meteringEnforced: isMeteringEnforced() };
    }
    const scope = await member.documentScope();
    const where = scopedDocumentWhere(org, scope);
    const readable = async (docIds: number[]) =>
        docIds.length
            ? (
                  await db
                      .select({ id: document.id })
                      .from(document)
                      .where(and(where, inArray(document.id, docIds)))
              ).map(d => d.id)
            : [];
    const authorize = async (docIds: number[], all: boolean) => {
        if (
            (all && scope.kind !== "everything") ||
            (await readable(docIds)).length !== new Set(docIds).size
        )
            throw new GrantsAdapterError(403, "Source access required");
    };
    switch (operation) {
        case "readable":
            return {
                documentIds: await readable(ids.parse(payload.documentIds)),
                all: scope.kind === "everything",
            };
        case "read_source": {
            const id = z.number().int().positive().parse(payload.documentId);
            await authorize([id], false);
            const rows = await db
                .select({ text: documentContextChunks.content })
                .from(documentContextChunks)
                .innerJoin(document, eq(documentContextChunks.documentId, document.id))
                .where(and(where, eq(document.id, id)))
                .orderBy(asc(documentContextChunks.id))
                .limit(400);
            return {
                text: rows
                    .map(r => r.text.trim())
                    .filter(Boolean)
                    .join("\n\n"),
            };
        }
        case "sources": {
            const q = typeof payload.q === "string" ? payload.q.trim() : "";
            const [rows, total] = await Promise.all([
                db
                    .select({
                        id: document.id,
                        title: document.title,
                        folder: document.category,
                        updatedAt: document.updatedAt,
                        createdAt: document.createdAt,
                    })
                    .from(document)
                    .where(and(where, q ? ilike(document.title, `%${q}%`) : undefined))
                    .orderBy(desc(document.createdAt))
                    .limit(30),
                db.select({ n: count() }).from(document).where(where),
            ]);
            return {
                sources: rows.map(({ createdAt, updatedAt, ...r }) => ({
                    ...r,
                    updatedAt: (updatedAt ?? createdAt).toISOString(),
                })),
                count: total[0]?.n ?? 0,
            };
        }
        case "profile":
        case "profile_status": {
            const row = await getProfileRow(org);
            const full = profileView(row?.metadata ?? null);
            const allowed = new Set(await readable(full.sourceDocumentIds));
            const view = profileView(row?.metadata ?? null, { canSee: id => allowed.has(id) });
            return operation === "profile_status"
                ? {
                      status: isBuilding(row, new Date())
                          ? "building"
                          : row?.builtAt
                            ? "ready"
                            : "empty",
                      builtAt: row?.builtAt?.toISOString() ?? null,
                      facts: view.facts.length,
                      documents: view.documents,
                  }
                : row?.builtAt && row.metadata
                  ? { ...view, builtAt: row.builtAt.toISOString() }
                  : null;
        }
        case "grant_sources":
            return describeGrantSources();
        case "export": {
            const p = z
                .object({
                    creationKey: z.string(),
                    category: z.literal("Proposals"),
                    sourceDocumentIds: ids,
                    title: z.string(),
                    filename: z.string(),
                    markdown: z.string(),
                })
                .parse(payload);
            if (!(await canPublishSources({ companyId: org, userId: actor.userId, ...p })))
                throw new GrantsAdapterError(
                    403,
                    "Check source access and destination sharing, or redraft answers with unknown sources, before exporting",
                    { code: "export_audience_denied" }
                );
            const stored = await uploadFile({
                filename: p.filename,
                data: Buffer.from(p.markdown),
                contentType: "text/markdown",
                userId: actor.userId,
                companyId: org,
            });
            const upload = await processDocumentUpload({
                user: { userId: actor.userId, companyId: org },
                documentName: `${p.title} — proposal`,
                rawDocumentUrl: stored.url,
                creationKey: p.creationKey,
                category: p.category,
                explicitStorageType: stored.provider,
                mimeType: "text/markdown",
                originalFilename: p.filename,
                requestUrl: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
            });
            return { documentId: upload.document.id };
        }
    }
    return scoped(org, actor.userId, async () => {
        switch (operation) {
            case "structured":
                return structuredCall(actor, payload, authorize);
            case "retrieve": {
                const branchKey = z
                    .string()
                    .regex(/^investigate:retrieve:[a-zA-Z0-9_-]{1,80}$/)
                    .optional()
                    .parse(payload.callKey);
                const hits = await withEffectReceipt(
                    actor,
                    branchKey ?? operation,
                    payload,
                    async () =>
                        (
                            await retrieveCompanySnippets({
                                companyId: Number(org),
                                query: z.string().parse(payload.query),
                                scope,
                                policy: {
                                    topK: 8,
                                    weights: [0.4, 0.6],
                                    maxSnippets: 8,
                                    maxSnippetChars: 700,
                                },
                                onError: "throw",
                            })
                        ).results.filter(documentBacked)
                );
                const evidence = hits.filter(documentBacked); // Also handle earlier receipts.
                await authorize(
                    evidence.map(hit => Number(hit.metadata.documentId ?? hit.documentId)),
                    false
                );
                return evidence;
            }
            case "searchGrants":
                return withEffectReceipt(actor, operation, payload, () =>
                    findGrants(
                        z
                            .object({
                                keywords: z.array(z.string()),
                                applicantType: z
                                    .enum([
                                        "nonprofit",
                                        "small_business",
                                        "for_profit",
                                        "individual",
                                        "any",
                                    ])
                                    .nullish(),
                                geography: z.string().nullish(),
                                includeWeb: z.boolean().optional(),
                                limit: z.number().int().optional(),
                            })
                            .transform(p => ({
                                ...p,
                                applicantType: p.applicantType ?? undefined,
                                geography: p.geography ?? undefined,
                            }))
                            .parse(payload)
                    )
                );
            case "fetchPage":
                return withEffectReceipt(actor, operation, payload, async () => {
                    const page = await fetchReadable(z.string().url().parse(payload.url));
                    return { title: page.title, text: page.text };
                });
            default:
                throw new GrantsAdapterError(404, "Unknown platform operation");
        }
    });
}
