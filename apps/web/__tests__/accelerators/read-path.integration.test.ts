import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { eq, sql } from "drizzle-orm";

import { configureDatabase, createDb, type Db } from "@launchstack/store/client";
import { company } from "@launchstack/store/schema";
import {
    CatalogueProgramSchema,
    FIT_DIMENSION_KEYS,
    FIT_RUBRIC_VERSION,
    type CatalogueProgram,
    type FitAssessmentV1,
    type PastCompany,
} from "@launchstack/pipelines/accelerators";
import { loadPublishedCatalogue } from "@launchstack/pipelines/accelerators/catalogue";
import {
    catalogueVersion,
    getCompanyMatch,
    importCatalogue,
    importPortfolioCompanies,
    importProgramIntelligence,
    listCatalogue,
    listCatalogueByIds,
    listCompanyMatches,
    listFitInputVersions,
    listPortfolioFingerprints,
    listProgramIntelligence,
    listProgramIntelligenceByIds,
    saveCompanyMatches,
    savePortfolioEmbeddings,
} from "@launchstack/pipelines/accelerators/db";
import { acceleratorPortfolioCompanies } from "@launchstack/pipelines/accelerators/schema";

import {
    createFounderWeeklyReviewTestDatabase,
    type FounderWeeklyReviewTestDatabase,
} from "../founderWeeklyReview/testDb";

const describeDb = process.env.LAUNCHSTACK_TEST_DATABASE_URL ? describe : describe.skip;

const FIXTURES = join(__dirname, "../../../../fixtures/accelerators");
// Sorted: a < b < c.
const IDS = ["500-global", "a16z-speedrun", "abovea-startup-accelerator"] as const;

const NO_EVIDENCE = { sourceIds: [], companyEvidenceIds: [] };

function assessment(): FitAssessmentV1 {
    return {
        rubricVersion: FIT_RUBRIC_VERSION,
        eligibility: { status: "unknown", note: "Admission is not verified." },
        dimensions: Object.fromEntries(
            FIT_DIMENSION_KEYS.map(key => [
                key,
                { score: null, applicable: true, note: "Unknown.", evidence: NO_EVIDENCE },
            ])
        ) as unknown as FitAssessmentV1["dimensions"],
    };
}

describeDb("accelerator read-path queries", () => {
    jest.setTimeout(120_000);
    let fixture: FounderWeeklyReviewTestDatabase;
    let connection: Db;
    let programs: CatalogueProgram[];
    let dossiers: ReturnType<typeof loadPublishedCatalogue>["dossiers"];

    beforeAll(async () => {
        fixture = await createFounderWeeklyReviewTestDatabase();
        const url = new URL(process.env.LAUNCHSTACK_TEST_DATABASE_URL!);
        url.pathname = `/${fixture.databaseName}`;
        connection = createDb({ url: url.toString(), maxConnections: 8 });
        configureDatabase(connection.db);
        programs = await Promise.all(
            IDS.map(async id =>
                CatalogueProgramSchema.parse(
                    JSON.parse(await readFile(join(FIXTURES, "programs", `${id}.json`), "utf8"))
                )
            )
        );
        const published = loadPublishedCatalogue(FIXTURES);
        dossiers = IDS.map(id => {
            const dossier = published.dossiers.find(item => item.programId === id);
            if (!dossier) throw new Error(`No dossier for ${id}`);
            return dossier;
        });
    });

    beforeEach(async () => {
        // Programs first: dossier rows have a foreign key to them. Re-importing the
        // originals also undoes any change an earlier test made.
        await importCatalogue(programs);
        await importProgramIntelligence(dossiers);
    });

    afterAll(async () => {
        await connection?.close();
        await fixture?.close();
    });

    it("lists only the requested Programs and dossiers, ignoring unknown ids, in id order", async () => {
        const [a, , c] = IDS;
        const programRows = await listCatalogueByIds([c, "missing", a]);
        expect(programRows.map(row => row.program.id)).toEqual([a, c]);
        const allPrograms = await listCatalogue();
        expect(programRows).toEqual(
            allPrograms.filter(row => row.program.id === a || row.program.id === c)
        );

        const dossierRows = await listProgramIntelligenceByIds([c, "missing", a]);
        expect(dossierRows.map(row => row.dossier.programId)).toEqual([a, c]);
        const allDossiers = await listProgramIntelligence();
        expect(dossierRows).toEqual(
            allDossiers.filter(row => row.dossier.programId === a || row.dossier.programId === c)
        );
    });

    it("returns nothing for an empty id list", async () => {
        expect(await listCatalogueByIds([])).toEqual([]);
        expect(await listProgramIntelligenceByIds([])).toEqual([]);
    });

    it("changes the version after an import updates a Program or a dossier, and not after an unchanged import", async () => {
        const v1 = await catalogueVersion();
        await importCatalogue(programs);
        await importProgramIntelligence(dossiers);
        expect(await catalogueVersion()).toEqual(v1);

        await importCatalogue([{ ...programs[0]!, name: `${programs[0]!.name} (renamed)` }]);
        const v2 = await catalogueVersion();
        expect(v2.programs).not.toEqual(v1.programs);
        expect(v2.intelligence).toEqual(v1.intelligence);

        const changed = {
            ...dossiers[0]!,
            checkedAt: new Date(Date.parse(dossiers[0]!.checkedAt) + 60_000).toISOString(),
        };
        await importProgramIntelligence([changed]);
        const v3 = await catalogueVersion();
        expect(v3.intelligence).not.toEqual(v2.intelligence);
        expect(v3.programs).toEqual(v2.programs);
    });

    it("changes after an update even when timestamps do not move", async () => {
        const before = await catalogueVersion();
        // Raw SQL, so nothing sets updated_at: it keeps whatever value it had.
        await fixture.db.execute(sql`
            UPDATE pdr_ai_v2_accelerator_programs
            SET program = jsonb_set(program, '{name}', '"Edited behind the importer"'),
                content_hash = repeat('f', 64),
                updated_at = updated_at
            WHERE id = ${IDS[0]}
        `);
        const after = await catalogueVersion();
        expect(after.programs.changedAt).toEqual(before.programs.changedAt);
        expect(after.programs.fingerprint).not.toEqual(before.programs.fingerprint);
    });

    it("versions each Program's embedded past companies, and moves the catalogue version on any portfolio write", async () => {
        const [a, b] = IDS;
        const past: PastCompany = {
            id: `${a}:fixture-co`,
            programId: a,
            slug: "fixture-co",
            externalId: "fixture-co",
            name: "Fixture Co",
            formerNames: [],
            batch: "Winter 2020",
            batchStartsOn: "2020-01-01",
            oneLiner: "Software for growing companies.",
            description: null,
            industries: [],
            tags: [],
            location: null,
            regions: [],
            status: "Active",
            teamSize: null,
            website: null,
            profileUrl: null,
            sourceUrl: "https://example.com/fixture-co",
        };
        const [dossierA, dossierB] = await listProgramIntelligenceByIds([a, b]);
        try {
            const v1 = await catalogueVersion();
            await importPortfolioCompanies(a, [past]);
            const v2 = await catalogueVersion();
            expect(v2.portfolio).not.toEqual(v1.portfolio);
            expect(v2.programs).toEqual(v1.programs);
            // Not embedded yet, so grading cannot compare it.
            expect((await listFitInputVersions([a])).get(a)).toEqual({
                dossierHash: dossierA!.contentHash,
                portfolioHash: null,
            });

            await savePortfolioEmbeddings([
                {
                    id: past.id,
                    embedding: Array.from({ length: 1536 }, (_, i) => (i % 8) / 8),
                    embeddingHash: "e".repeat(64),
                },
            ]);
            const v3 = await catalogueVersion();
            expect(v3.portfolio).not.toEqual(v2.portfolio);
            const embedded = (await listFitInputVersions([a])).get(a)!.portfolioHash;
            expect(embedded).toMatch(/^[a-f0-9]{32}$/);
            expect(await listPortfolioFingerprints()).toEqual(new Map([[a, embedded]]));

            // A changed record keeps its embedding but changes what grading compares.
            await importPortfolioCompanies(a, [{ ...past, name: "Fixture Co (renamed)" }]);
            expect((await catalogueVersion()).portfolio).not.toEqual(v3.portfolio);
            expect((await listFitInputVersions([a])).get(a)!.portfolioHash).not.toBe(embedded);

            // Only the requested Programs; one with neither a dossier nor past companies is absent.
            expect(await listFitInputVersions([b, "missing"])).toEqual(
                new Map([[b, { dossierHash: dossierB!.contentHash, portfolioHash: null }]])
            );
            expect(await listFitInputVersions([])).toEqual(new Map());
        } finally {
            await fixture.db
                .delete(acceleratorPortfolioCompanies)
                .where(eq(acceleratorPortfolioCompanies.programId, a));
        }
    });

    it("reads one company's fit for one Program, and null for another company", async () => {
        const rows = await fixture.db
            .insert(company)
            .values([
                { name: "Read path A", numberOfEmployees: "1" },
                { name: "Read path B", numberOfEmployees: "1" },
            ])
            .returning({ id: company.id });
        const a = BigInt(rows[0]!.id);
        const b = BigInt(rows[1]!.id);
        await saveCompanyMatches(a, "profile-hash", [
            { programId: IDS[0], programHash: "a".repeat(64), assessment: assessment() },
        ]);
        const fit = await getCompanyMatch(a, IDS[0]);
        expect(fit).not.toBeNull();
        expect(fit).toEqual((await listCompanyMatches(a))[IDS[0]]);
        expect(await getCompanyMatch(b, IDS[0])).toBeNull();
        expect(await getCompanyMatch(a, IDS[1])).toBeNull();
    });
});
