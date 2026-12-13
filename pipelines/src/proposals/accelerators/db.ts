import {
    and,
    asc,
    cosineDistance,
    eq,
    exists,
    inArray,
    isNotNull,
    lte,
    ne,
    notInArray,
    or,
    sql,
} from "drizzle-orm";
import { z } from "zod";

import { getDb } from "@launchstack/store/client";

import { proposalApplications } from "../schema";
import { FitAssessmentV1Schema, type FitAssessmentV1, type FitInputVersions } from "./fit";
import { hashValue } from "./hash";
import { ProgramIntelligenceSchema, type ProgramIntelligence } from "./intelligence";
import { sanitizeCatalogueProgram } from "./sanitize";
import {
    acceleratorApplicationResponses,
    acceleratorCompanyMatches,
    acceleratorPortfolioCompanies,
    acceleratorProgramIntelligence,
    acceleratorProfileEmbeddings,
    acceleratorPrograms,
    acceleratorTrackerOpportunities,
} from "./schema";
import type { ApplicationResponse, PastCompany } from "./similar-companies";
import {
    AcceleratorError,
    CatalogueProgramSchema,
    type CatalogueProgram,
    type StoredFit,
} from "./types";

export async function listCatalogue(): Promise<
    { program: CatalogueProgram; contentHash: string }[]
> {
    return getDb()
        .select({
            program: acceleratorPrograms.program,
            contentHash: acceleratorPrograms.contentHash,
        })
        .from(acceleratorPrograms)
        .orderBy(asc(acceleratorPrograms.id));
}

export async function getCatalogueProgram(
    programId: string
): Promise<{ program: CatalogueProgram; contentHash: string } | null> {
    const [row] = await getDb()
        .select({
            program: acceleratorPrograms.program,
            contentHash: acceleratorPrograms.contentHash,
        })
        .from(acceleratorPrograms)
        .where(eq(acceleratorPrograms.id, programId))
        .limit(1);
    return row ?? null;
}

/** Validate the entire batch before opening the one import transaction. No company API calls this. */
export async function importCatalogue(
    records: CatalogueProgram[],
    options?: { prune?: boolean }
): Promise<{
    inserted: number;
    updated: number;
    unchanged: number;
    pruned?: string[];
    keptReferenced?: string[];
}> {
    // Scraped text is stored plain and bounded; the result is validated again.
    const parsed = z
        .array(CatalogueProgramSchema)
        .parse(z.array(CatalogueProgramSchema).parse(records).map(sanitizeCatalogueProgram));
    if (new Set(parsed.map(program => program.id)).size !== parsed.length) {
        throw new AcceleratorError(
            "A catalogue import cannot repeat a Program ID",
            400,
            "duplicate_program"
        );
    }
    const values = parsed
        .map(program => ({ id: program.id, program, contentHash: hashValue(program) }))
        .sort((a, b) => a.id.localeCompare(b.id));
    return getDb().transaction(async tx => {
        const counts = { inserted: 0, updated: 0, unchanged: 0 };
        for (const value of values) {
            // The insert serializes competing imports even when the row did not exist at SELECT time.
            const inserted = await tx
                .insert(acceleratorPrograms)
                .values(value)
                .onConflictDoNothing()
                .returning({ id: acceleratorPrograms.id });
            if (inserted.length > 0) {
                counts.inserted++;
                continue;
            }
            const [existing] = await tx
                .select()
                .from(acceleratorPrograms)
                .where(eq(acceleratorPrograms.id, value.id))
                .for("update");
            if (!existing)
                throw new AcceleratorError(
                    "Program changed during import; retry the batch",
                    409,
                    "catalogue_conflict"
                );
            if (existing.contentHash === value.contentHash) {
                counts.unchanged++;
                continue;
            }
            await tx
                .update(acceleratorPrograms)
                .set({
                    program: value.program,
                    contentHash: value.contentHash,
                    updatedAt: new Date(),
                })
                .where(eq(acceleratorPrograms.id, value.id));
            counts.updated++;
        }
        if (!options?.prune) return counts;

        // Lock first so a new foreign-key reference cannot appear after we check for references.
        const candidates = await tx
            .select({ id: acceleratorPrograms.id })
            .from(acceleratorPrograms)
            .where(
                notInArray(
                    acceleratorPrograms.id,
                    values.map(value => value.id)
                )
            )
            .orderBy(asc(acceleratorPrograms.id))
            .for("update");
        if (candidates.length === 0) return { ...counts, pruned: [], keptReferenced: [] };

        const references = await tx
            .select({ id: acceleratorPrograms.id })
            .from(acceleratorPrograms)
            .where(
                and(
                    inArray(
                        acceleratorPrograms.id,
                        candidates.map(({ id }) => id)
                    ),
                    or(
                        exists(
                            tx
                                .select({ id: acceleratorTrackerOpportunities.id })
                                .from(acceleratorTrackerOpportunities)
                                .where(
                                    eq(
                                        acceleratorTrackerOpportunities.programId,
                                        acceleratorPrograms.id
                                    )
                                )
                        ),
                        exists(
                            tx
                                .select({ id: proposalApplications.id })
                                .from(proposalApplications)
                                .where(eq(proposalApplications.programId, acceleratorPrograms.id))
                        )
                    )
                )
            );
        const referencedIds = new Set(references.map(({ id }) => id));
        const pruned: string[] = [];
        const keptReferenced: string[] = [];
        for (const { id } of candidates) {
            if (referencedIds.has(id)) keptReferenced.push(id);
            else pruned.push(id);
        }
        if (pruned.length > values.length) {
            throw new AcceleratorError(
                `Refusing to prune ${pruned.length} Programs when only ${values.length} were supplied. Import the full catalogue with --prune.`,
                400,
                "partial_catalogue"
            );
        }
        if (pruned.length > 0) {
            await tx.delete(acceleratorPrograms).where(inArray(acceleratorPrograms.id, pruned));
        }
        return { ...counts, pruned, keptReferenced };
    });
}

export interface TableVersion {
    count: number;
    /** Latest write time as Postgres text, so microseconds survive. */
    changedAt: string | null;
    /** Hash of every id and content hash, so a change that leaves timestamps alone still shows. */
    fingerprint: string | null;
}

export interface CatalogueVersion {
    programs: TableVersion;
    intelligence: TableVersion;
    /** Past companies: fit hashes include each Program's embedded portfolio (`fitInputHash`). */
    portfolio: TableVersion;
}

/** A cheap "has anything changed?" check. It reads short columns only, never the JSON. */
export async function catalogueVersion(): Promise<CatalogueVersion> {
    const db = getDb();
    const [programs] = await db
        .select({
            count: sql<number>`count(*)::int`,
            changedAt: sql<
                string | null
            >`max(coalesce(${acceleratorPrograms.updatedAt}, ${acceleratorPrograms.createdAt}))::text`,
            fingerprint: sql<
                string | null
            >`md5(string_agg(${acceleratorPrograms.id} || ':' || ${acceleratorPrograms.contentHash}, ',' order by ${acceleratorPrograms.id}))`,
        })
        .from(acceleratorPrograms);
    const [intelligence] = await db
        .select({
            count: sql<number>`count(*)::int`,
            changedAt: sql<
                string | null
            >`max(coalesce(${acceleratorProgramIntelligence.updatedAt}, ${acceleratorProgramIntelligence.createdAt}))::text`,
            fingerprint: sql<
                string | null
            >`md5(string_agg(${acceleratorProgramIntelligence.programId} || ':' || ${acceleratorProgramIntelligence.contentHash}, ',' order by ${acceleratorProgramIntelligence.programId}))`,
        })
        .from(acceleratorProgramIntelligence);
    // Thousands of rows per Supported Program, read on every list request: a sum of per-row
    // hashes avoids building one long string, and still moves when any row's content or
    // embedding changes. Embedding writes set `updated_at` as well.
    const [portfolio] = await db
        .select({
            count: sql<number>`count(*)::int`,
            changedAt: sql<
                string | null
            >`max(coalesce(${acceleratorPortfolioCompanies.updatedAt}, ${acceleratorPortfolioCompanies.collectedAt}))::text`,
            fingerprint: sql<
                string | null
            >`sum(hashtextextended(${acceleratorPortfolioCompanies.id} || ':' || ${acceleratorPortfolioCompanies.contentHash} || ':' || coalesce(${acceleratorPortfolioCompanies.embeddingHash}, ''), 0))::text`,
        })
        .from(acceleratorPortfolioCompanies);
    const empty: TableVersion = { count: 0, changedAt: null, fingerprint: null };
    return {
        programs: programs ?? empty,
        intelligence: intelligence ?? empty,
        portfolio: portfolio ?? empty,
    };
}

export async function listCatalogueByIds(
    ids: readonly string[]
): Promise<{ program: CatalogueProgram; contentHash: string }[]> {
    if (ids.length === 0) return [];
    return getDb()
        .select({
            program: acceleratorPrograms.program,
            contentHash: acceleratorPrograms.contentHash,
        })
        .from(acceleratorPrograms)
        .where(inArray(acceleratorPrograms.id, [...ids]))
        .orderBy(asc(acceleratorPrograms.id));
}

/** Run polling needs only names, not the full public catalogue documents. */
export async function listCatalogueNamesByIds(
    ids: readonly string[]
): Promise<{ id: string; name: string }[]> {
    if (ids.length === 0) return [];
    return getDb()
        .select({
            id: acceleratorPrograms.id,
            name: sql<string>`${acceleratorPrograms.program}->>'name'`,
        })
        .from(acceleratorPrograms)
        .where(inArray(acceleratorPrograms.id, [...ids]));
}

export async function listProgramIntelligenceByIds(
    ids: readonly string[]
): Promise<{ dossier: ProgramIntelligence; contentHash: string }[]> {
    if (ids.length === 0) return [];
    return getDb()
        .select({
            dossier: acceleratorProgramIntelligence.dossier,
            contentHash: acceleratorProgramIntelligence.contentHash,
        })
        .from(acceleratorProgramIntelligence)
        .where(inArray(acceleratorProgramIntelligence.programId, [...ids]))
        .orderBy(asc(acceleratorProgramIntelligence.programId));
}

/**
 * Per Program, a fingerprint of the past companies its portfolio dimension compares:
 * the embedded ones (see `findSimilarPortfolioCompanies`), by id, content and embedded
 * text. A Program with none is absent. All Programs when `ids` is omitted.
 */
export async function listPortfolioFingerprints(
    ids?: readonly string[]
): Promise<Map<string, string>> {
    if (ids?.length === 0) return new Map();
    const rows = await getDb()
        .select({
            programId: acceleratorPortfolioCompanies.programId,
            fingerprint: sql<string>`md5(string_agg(${acceleratorPortfolioCompanies.id} || ':' || ${acceleratorPortfolioCompanies.contentHash} || ':' || coalesce(${acceleratorPortfolioCompanies.embeddingHash}, ''), ',' order by ${acceleratorPortfolioCompanies.id}))`,
        })
        .from(acceleratorPortfolioCompanies)
        .where(
            and(
                isNotNull(acceleratorPortfolioCompanies.embedding),
                ids ? inArray(acceleratorPortfolioCompanies.programId, [...ids]) : undefined
            )
        )
        .groupBy(acceleratorPortfolioCompanies.programId);
    return new Map(rows.map(row => [row.programId, row.fingerprint]));
}

/**
 * Per Program, the dossier and portfolio versions `fitInputHash` combines with its
 * catalogue `contentHash`. Short columns only, never the JSON. A Program with neither is
 * absent. All Programs when `ids` is omitted.
 */
export async function listFitInputVersions(
    ids?: readonly string[]
): Promise<Map<string, FitInputVersions>> {
    if (ids?.length === 0) return new Map();
    const [dossiers, portfolios] = await Promise.all([
        getDb()
            .select({
                programId: acceleratorProgramIntelligence.programId,
                contentHash: acceleratorProgramIntelligence.contentHash,
            })
            .from(acceleratorProgramIntelligence)
            .where(ids ? inArray(acceleratorProgramIntelligence.programId, [...ids]) : undefined),
        listPortfolioFingerprints(ids),
    ]);
    const versions = new Map<string, FitInputVersions>();
    for (const { programId, contentHash } of dossiers) {
        versions.set(programId, { dossierHash: contentHash, portfolioHash: null });
    }
    for (const [programId, fingerprint] of portfolios) {
        versions.set(programId, {
            dossierHash: versions.get(programId)?.dossierHash ?? null,
            portfolioHash: fingerprint,
        });
    }
    return versions;
}

/** Public program facts only. This does not read or write company fit or tracking. */
export async function listProgramIntelligence(): Promise<
    { dossier: ProgramIntelligence; contentHash: string }[]
> {
    return getDb()
        .select({
            dossier: acceleratorProgramIntelligence.dossier,
            contentHash: acceleratorProgramIntelligence.contentHash,
        })
        .from(acceleratorProgramIntelligence)
        .orderBy(asc(acceleratorProgramIntelligence.programId));
}

export async function importProgramIntelligence(
    records: ProgramIntelligence[]
): Promise<{ inserted: number; updated: number; unchanged: number }> {
    const parsed = z.array(ProgramIntelligenceSchema).parse(records);
    if (new Set(parsed.map(dossier => dossier.programId)).size !== parsed.length) {
        throw new AcceleratorError(
            "A program-intelligence import cannot repeat a Program ID",
            400,
            "duplicate_program"
        );
    }
    const values = parsed
        .map(dossier => ({
            programId: dossier.programId,
            dossier,
            contentHash: hashValue(dossier),
        }))
        .sort((a, b) => a.programId.localeCompare(b.programId));
    return getDb().transaction(async tx => {
        const counts = { inserted: 0, updated: 0, unchanged: 0 };
        for (const value of values) {
            const inserted = await tx
                .insert(acceleratorProgramIntelligence)
                .values(value)
                .onConflictDoNothing()
                .returning({ id: acceleratorProgramIntelligence.programId });
            if (inserted.length > 0) {
                counts.inserted++;
                continue;
            }
            const [existing] = await tx
                .select()
                .from(acceleratorProgramIntelligence)
                .where(eq(acceleratorProgramIntelligence.programId, value.programId))
                .for("update");
            if (!existing) {
                throw new AcceleratorError(
                    "Program intelligence changed during import; retry the batch",
                    409,
                    "catalogue_conflict"
                );
            }
            if (existing.contentHash === value.contentHash) {
                counts.unchanged++;
                continue;
            }
            await tx
                .update(acceleratorProgramIntelligence)
                .set({
                    dossier: value.dossier,
                    contentHash: value.contentHash,
                    updatedAt: new Date(),
                })
                .where(eq(acceleratorProgramIntelligence.programId, value.programId));
            counts.updated++;
        }
        return counts;
    });
}

/** Older rows (pre-fit-v1 single score) read as null rather than failing the page. */
function readAssessment(value: unknown): FitAssessmentV1 | null {
    const parsed = FitAssessmentV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

function toStoredFit(row: typeof acceleratorCompanyMatches.$inferSelect): StoredFit {
    return {
        assessment: readAssessment(row.assessment),
        profileHash: row.profileHash,
        programHash: row.programHash,
        rubricVersion: row.rubricVersion,
        checkedAt: row.checkedAt.toISOString(),
    };
}

export async function listCompanyMatches(companyId: bigint): Promise<Record<string, StoredFit>> {
    const rows = await getDb()
        .select()
        .from(acceleratorCompanyMatches)
        .where(eq(acceleratorCompanyMatches.companyId, companyId));
    return Object.fromEntries(rows.map(row => [row.programId, toStoredFit(row)]));
}

/** One company's saved fit for one Program, or null when it has none. */
export async function getCompanyMatch(
    companyId: bigint,
    programId: string
): Promise<StoredFit | null> {
    const [row] = await getDb()
        .select()
        .from(acceleratorCompanyMatches)
        .where(
            and(
                eq(acceleratorCompanyMatches.companyId, companyId),
                eq(acceleratorCompanyMatches.programId, programId)
            )
        )
        .limit(1);
    return row ? toStoredFit(row) : null;
}

/**
 * Upserts one result per company and Program. `checkedAt` is when the scoring
 * run started: a row is replaced only by a run that started at the same time or
 * later, so a batch from a run that timed out cannot overwrite a newer run's
 * result when it finishes late. Returns the Program IDs actually written; one
 * whose stored result came from a newer run is left out.
 */
export async function saveCompanyMatches(
    companyId: bigint,
    profileHash: string,
    results: { programId: string; programHash: string; assessment: FitAssessmentV1 }[],
    checkedAt: Date = new Date()
): Promise<string[]> {
    const parsed = z
        .array(
            z
                .object({
                    programId: z.string().min(1).max(64),
                    programHash: z.string().regex(/^[a-f0-9]{64}$/),
                    assessment: FitAssessmentV1Schema,
                })
                .strict()
        )
        .parse(results);
    if (!profileHash || new Set(parsed.map(result => result.programId)).size !== parsed.length) {
        throw new AcceleratorError(
            "Match results require a profile hash and unique Program IDs",
            400,
            "invalid_matches"
        );
    }
    return getDb().transaction(async db => {
        const written: string[] = [];
        for (const result of [...parsed].sort((a, b) => a.programId.localeCompare(b.programId))) {
            // A row the fence keeps returns nothing.
            const rows = await db
                .insert(acceleratorCompanyMatches)
                .values({
                    companyId,
                    profileHash,
                    checkedAt,
                    rubricVersion: result.assessment.rubricVersion,
                    ...result,
                })
                .onConflictDoUpdate({
                    target: [
                        acceleratorCompanyMatches.companyId,
                        acceleratorCompanyMatches.programId,
                    ],
                    set: {
                        assessment: result.assessment,
                        profileHash,
                        programHash: result.programHash,
                        rubricVersion: result.assessment.rubricVersion,
                        checkedAt,
                    },
                    setWhere: lte(acceleratorCompanyMatches.checkedAt, checkedAt),
                })
                .returning({ programId: acceleratorCompanyMatches.programId });
            written.push(...rows.map(row => row.programId));
        }
        return written;
    });
}

export interface ImportCounts {
    inserted: number;
    updated: number;
    unchanged: number;
}

const INSERT_CHUNK = 500;

/**
 * Upsert one Supported accelerator's past companies in a single transaction.
 * Companies absent from this collection are kept, like catalogue Programs.
 * Operator command only; no company API calls this.
 */
export async function importPortfolioCompanies(
    programId: string,
    companies: PastCompany[]
): Promise<ImportCounts> {
    if (new Set(companies.map(company => company.id)).size !== companies.length) {
        throw new AcceleratorError(
            "A collection cannot repeat a company",
            400,
            "duplicate_company"
        );
    }
    if (companies.some(company => company.programId !== programId)) {
        throw new AcceleratorError(
            "Every company must belong to the imported Program",
            400,
            "wrong_program"
        );
    }
    return getDb().transaction(async tx => {
        const existing = new Map(
            (
                await tx
                    .select({
                        id: acceleratorPortfolioCompanies.id,
                        contentHash: acceleratorPortfolioCompanies.contentHash,
                    })
                    .from(acceleratorPortfolioCompanies)
                    .where(eq(acceleratorPortfolioCompanies.programId, programId))
                    .for("update")
            ).map(row => [row.id, row.contentHash])
        );
        const counts: ImportCounts = { inserted: 0, updated: 0, unchanged: 0 };
        const fresh = [];
        for (const company of companies) {
            const contentHash = hashValue(company);
            const known = existing.get(company.id);
            if (known === undefined) {
                fresh.push({
                    id: company.id,
                    programId,
                    company,
                    batchStartsOn: company.batchStartsOn,
                    contentHash,
                });
            } else if (known === contentHash) {
                counts.unchanged++;
            } else {
                await tx
                    .update(acceleratorPortfolioCompanies)
                    .set({ company, batchStartsOn: company.batchStartsOn, contentHash })
                    .where(eq(acceleratorPortfolioCompanies.id, company.id));
                counts.updated++;
            }
        }
        for (let start = 0; start < fresh.length; start += INSERT_CHUNK) {
            await tx
                .insert(acceleratorPortfolioCompanies)
                .values(fresh.slice(start, start + INSERT_CHUNK));
        }
        counts.inserted = fresh.length;
        return counts;
    });
}

/** Companies whose stored embedding is missing or was made from different text or model. */
export async function listPortfolioEmbeddingWork(
    programId: string,
    embeddingHashOf: (company: PastCompany) => string
): Promise<{ id: string; company: PastCompany; embeddingHash: string }[]> {
    const rows = await getDb()
        .select({
            id: acceleratorPortfolioCompanies.id,
            company: acceleratorPortfolioCompanies.company,
            embeddingHash: acceleratorPortfolioCompanies.embeddingHash,
        })
        .from(acceleratorPortfolioCompanies)
        .where(eq(acceleratorPortfolioCompanies.programId, programId))
        .orderBy(asc(acceleratorPortfolioCompanies.id));
    return rows
        .map(row => ({ ...row, wanted: embeddingHashOf(row.company) }))
        .filter(row => row.embeddingHash !== row.wanted)
        .map(row => ({ id: row.id, company: row.company, embeddingHash: row.wanted }));
}

export async function savePortfolioEmbeddings(
    rows: { id: string; embedding: number[]; embeddingHash: string }[]
): Promise<void> {
    await getDb().transaction(async tx => {
        for (const row of rows) {
            await tx
                .update(acceleratorPortfolioCompanies)
                .set({ embedding: row.embedding, embeddingHash: row.embeddingHash })
                .where(eq(acceleratorPortfolioCompanies.id, row.id));
        }
    });
}

/** Upsert published applications; a company link that does not resolve is stored as null. */
export async function importApplicationResponses(
    responses: ApplicationResponse[]
): Promise<ImportCounts> {
    if (new Set(responses.map(response => response.id)).size !== responses.length) {
        throw new AcceleratorError(
            "A collection cannot repeat an application",
            400,
            "duplicate_application"
        );
    }
    return getDb().transaction(async tx => {
        const linked = responses.map(response => response.companyId).filter(id => id !== null);
        const known = new Set(
            linked.length === 0
                ? []
                : (
                      await tx
                          .select({ id: acceleratorPortfolioCompanies.id })
                          .from(acceleratorPortfolioCompanies)
                          .where(inArray(acceleratorPortfolioCompanies.id, linked))
                  ).map(row => row.id)
        );
        const counts: ImportCounts = { inserted: 0, updated: 0, unchanged: 0 };
        for (const candidate of responses) {
            const response =
                candidate.companyId && !known.has(candidate.companyId)
                    ? { ...candidate, companyId: null }
                    : candidate;
            const contentHash = hashValue(response);
            const [existing] = await tx
                .select({ contentHash: acceleratorApplicationResponses.contentHash })
                .from(acceleratorApplicationResponses)
                .where(eq(acceleratorApplicationResponses.id, response.id))
                .for("update");
            if (existing?.contentHash === contentHash) {
                counts.unchanged++;
                continue;
            }
            await tx
                .insert(acceleratorApplicationResponses)
                .values({
                    id: response.id,
                    programId: response.programId,
                    companyId: response.companyId,
                    response,
                    contentHash,
                })
                .onConflictDoUpdate({
                    target: acceleratorApplicationResponses.id,
                    set: { companyId: response.companyId, response, contentHash },
                });
            if (existing) counts.updated++;
            else counts.inserted++;
        }
        return counts;
    });
}

export async function countPortfolio(
    programId: string
): Promise<{ companies: number; embedded: number; applications: number }> {
    const [companies] = await getDb()
        .select({
            total: sql<number>`count(*)::int`,
            embedded: sql<number>`count(${acceleratorPortfolioCompanies.embedding})::int`,
        })
        .from(acceleratorPortfolioCompanies)
        .where(eq(acceleratorPortfolioCompanies.programId, programId));
    const [applications] = await getDb()
        .select({ total: sql<number>`count(*)::int` })
        .from(acceleratorApplicationResponses)
        .where(
            and(
                eq(acceleratorApplicationResponses.programId, programId),
                sql`${acceleratorApplicationResponses.companyId} is not null`
            )
        );
    return {
        companies: companies?.total ?? 0,
        embedded: companies?.embedded ?? 0,
        applications: applications?.total ?? 0,
    };
}

/** A Program is Supported only once its past companies are collected and embedded. */
export async function isSupportedAccelerator(programId: string): Promise<boolean> {
    const [row] = await getDb()
        .select({ id: acceleratorPortfolioCompanies.id })
        .from(acceleratorPortfolioCompanies)
        .where(
            and(
                eq(acceleratorPortfolioCompanies.programId, programId),
                isNotNull(acceleratorPortfolioCompanies.embedding)
            )
        )
        .limit(1);
    return row !== undefined;
}

/** Whether any of these Programs has embedded past companies to compare with. */
export async function hasSupportedAccelerator(programIds: readonly string[]): Promise<boolean> {
    if (!programIds.length) return false;
    const [row] = await getDb()
        .select({ id: acceleratorPortfolioCompanies.id })
        .from(acceleratorPortfolioCompanies)
        .where(
            and(
                inArray(acceleratorPortfolioCompanies.programId, [...programIds]),
                isNotNull(acceleratorPortfolioCompanies.embedding)
            )
        )
        .limit(1);
    return row !== undefined;
}

/** Nearest past companies by cosine similarity. */
export async function findSimilarPortfolioCompanies(
    programId: string,
    embedding: number[],
    options: { limit: number }
): Promise<{ company: PastCompany; similarity: number }[]> {
    const distance = cosineDistance(acceleratorPortfolioCompanies.embedding, embedding);
    return getDb()
        .select({
            company: acceleratorPortfolioCompanies.company,
            similarity: sql<number>`1 - (${distance})`,
        })
        .from(acceleratorPortfolioCompanies)
        .where(
            and(
                eq(acceleratorPortfolioCompanies.programId, programId),
                isNotNull(acceleratorPortfolioCompanies.embedding)
            )
        )
        .orderBy(distance)
        .limit(options.limit);
}

/** The stored embedding of this exact profile text under this model, if there is one. */
export async function getProfileEmbedding(
    companyId: bigint,
    profileHash: string,
    model: string
): Promise<number[] | null> {
    const [row] = await getDb()
        .select({ embedding: acceleratorProfileEmbeddings.embedding })
        .from(acceleratorProfileEmbeddings)
        .where(
            and(
                eq(acceleratorProfileEmbeddings.companyId, companyId),
                eq(acceleratorProfileEmbeddings.profileHash, profileHash),
                eq(acceleratorProfileEmbeddings.model, model)
            )
        )
        .limit(1);
    return row?.embedding ?? null;
}

/**
 * Keep the embedding of the company's current profile text under this model, and drop
 * the ones of earlier texts: only the current profile is ever compared. Saving the same
 * profile twice (two runs racing) keeps the first.
 */
export async function saveProfileEmbedding(
    companyId: bigint,
    profileHash: string,
    model: string,
    embedding: number[]
): Promise<void> {
    await getDb().transaction(async tx => {
        await tx
            .insert(acceleratorProfileEmbeddings)
            .values({ companyId, profileHash, model, embedding })
            .onConflictDoNothing();
        await tx
            .delete(acceleratorProfileEmbeddings)
            .where(
                and(
                    eq(acceleratorProfileEmbeddings.companyId, companyId),
                    eq(acceleratorProfileEmbeddings.model, model),
                    ne(acceleratorProfileEmbeddings.profileHash, profileHash)
                )
            );
    });
}

export async function listApplicationResponses(programId: string): Promise<ApplicationResponse[]> {
    const rows = await getDb()
        .select({ response: acceleratorApplicationResponses.response })
        .from(acceleratorApplicationResponses)
        .where(eq(acceleratorApplicationResponses.programId, programId))
        .orderBy(asc(acceleratorApplicationResponses.id));
    return rows.map(row => row.response);
}
