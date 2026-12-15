import postgres from "postgres";
import { canonicalTextHash } from "@launchstack/store/document-digests";
import {
    lexicalTopicCandidateProvider,
    resolveTopicCandidateInputs,
} from "~/server/vantage/weekly-review-candidate-provider";
import type { WeeklyReviewAuthorityActor } from "~/server/vantage/weekly-review-authority";
import type { TopicManifest } from "~/server/vantage/weekly-review-topic-types";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";

// Opt in only with the seeded, disposable evaluation clone. The historical
// identity and source hashes are documented in vantage-quality-check-20261205.md
// and vantage-retrieval-funnel-20261205.md. Credentials come from the environment.
const fixtureUrl = process.env.VANTAGE_NORTHSTAR_RELEVANCE_PG_URL;
const companyId = "2";
const ownerId = "rz8IzmbEcT9f5bqJBEeUUyKVzgLc15UZ";
const reviewId = "aaa1aba6-eb35-415a-bfa0-0f5f01cf3786";
const historicalSources = [
    {
        id: "13",
        version: "14",
        hash: "90aa09e388e34a62de14bd0f20fd6ab7af7b0b785b4b7fc9163e0ee27cfd6f24",
    },
    {
        id: "14",
        version: "15",
        hash: "bd1bba8bc296d293554f98f2560ebd0f51948178bfe45db2daa38a743371723c",
    },
    {
        id: "18",
        version: "20",
        hash: "6fda5ea047cb8c7a122ee7d38243ccf483282af03d8b26d91de3143676132801",
    },
    {
        id: "19",
        version: "21",
        hash: "69243e1bb2e0d5c7a9cb761a8fc122ab6ca909c91555e59275901b37520dbb9d",
    },
    {
        id: "23",
        version: "26",
        hash: "3fd0d97326eee3c30dde4aa2f9fa7174266705c1cc8bad7c184960c028fcc741",
    },
];

(fixtureUrl ? describe : describe.skip)("seeded Northstar relevance offers, read-only", () => {
    let sql: ReturnType<typeof postgres>;

    beforeAll(() => {
        const url = new URL(fixtureUrl!);
        if (
            url.protocol !== "postgres:" ||
            url.hostname !== "127.0.0.1" ||
            url.pathname !== "/vantage_relevance_20261205" ||
            url.search ||
            url.hash
        )
            throw Error("Explicit disposable Northstar relevance fixture required");
        sql = postgres(fixtureUrl!, { max: 1, connect_timeout: 5, max_lifetime: 0 });
    });

    afterAll(async () => {
        await sql?.end();
    });

    it("offers all five pinned historical versions within the original lanes and budgets", async () => {
        await sql.begin("isolation level repeatable read read only", async transaction => {
            const [database] = await transaction`SELECT current_database() AS name`;
            expect(database?.name).toBe("vantage_relevance_20261205");
            const [mode] = await transaction.unsafe("SHOW transaction_read_only");
            expect(mode?.transaction_read_only).toBe("on");
            const [membership] = await transaction.unsafe(
                `SELECT c.name,m.role,m.status FROM pdr_ai_v2_company c
                 JOIN pdr_ai_v2_user_company_memberships m ON m.company_id=c.id
                 JOIN pdr_ai_v2_users u ON u.id=m.user_id
                 WHERE c.id=$1::bigint AND u."userId"=$2`,
                [companyId, ownerId]
            );
            expect(membership).toEqual({
                name: "Northstar V2 Admission Demo",
                role: "owner",
                status: "active",
            });
            const [preferences] = await transaction.unsafe(
                "SELECT business_role_context FROM pdr_ai_v2_vantage_weekly_review_preferences WHERE company_id=$1::bigint AND actor_id=$2",
                [companyId, ownerId]
            );
            expect(preferences?.business_role_context).toMatchObject({
                primaryRole: "Operations lead",
                confirmed: true,
                companyId,
                confirmedBy: ownerId,
                responsibilities: [
                    "Track cross-team delivery readiness, risk and operating decisions.",
                ],
                priorities: [
                    "Resolve the recorded project questions using current source evidence.",
                ],
            });
            // This historical configuration used the default empty goal list.
            // Check absence without selecting any encrypted settings payload.
            const settings = await transaction.unsafe(
                "SELECT 1 FROM pdr_ai_v2_vantage_v2_settings WHERE company_id=$1::bigint AND owner_id=$2",
                [companyId, ownerId]
            );
            expect(settings).toHaveLength(0);
            const [saved] = await transaction.unsafe(
                "SELECT manifest,manifest_hash FROM pdr_ai_v2_vantage_weekly_review_run_manifests WHERE run_id=$1::uuid AND company_id=$2::bigint AND owner_id=$3",
                [reviewId, companyId, ownerId]
            );
            expect(saved?.manifest_hash).toBe(
                "e4cc9cf1f35bed378c904139916e14909a78b3f10a275217a65695f1a1824dc4"
            );
            const manifest = saved!.manifest as TopicManifest;
            expect(manifest.week).toBe("2026-10-19");
            expect(manifest.cutoff).toBe("2026-10-26T00:00:00.000Z");
            expect(
                manifest.fixed.map(source => [source.id, source.version, source.purpose])
            ).toEqual([
                ["151", "194", "company-architecture"],
                ["152", "195", "workspace-required"],
            ]);

            let loadedBytes = 0;
            const requestedVersions: string[] = [];
            const query: WeeklyReviewQuery = async (statement, parameters = []) => {
                const rows = await transaction.unsafe(
                    statement,
                    parameters as Parameters<typeof transaction.unsafe>[1]
                );
                if (statement.includes("SELECT v.id::text AS version, body.text")) {
                    requestedVersions.push(...(parameters[0] as string[]));
                    for (const row of rows) {
                        expect(typeof row.text).toBe("string");
                        loadedBytes += Buffer.byteLength(String(row.text), "utf8");
                    }
                }
                return rows;
            };
            const actor: WeeklyReviewAuthorityActor = {
                companyId,
                userId: ownerId,
                role: "owner",
                canRead: true,
                canMutate: true,
                documentScope: { kind: "everything" },
            };
            const resolved = await resolveTopicCandidateInputs(
                query,
                actor,
                manifest.cutoff,
                manifest.carryover
            );
            expect(resolved.carryoverIds).toEqual([]);
            expect(
                resolved.topics.map(topic => ({
                    title: topic.title,
                    openQuestions: topic.openQuestions,
                    watches: topic.watches,
                    keywords: topic.keywords,
                    decisionChangers: topic.decisionChangers,
                    people: topic.people,
                    metrics: topic.metrics,
                }))
            ).toEqual([
                {
                    title: "Aster",
                    openQuestions: [
                        "Can the Aster team move the river depot onto unattended night departures this week?",
                    ],
                    watches: [],
                    keywords: ["Aster"],
                    decisionChangers: [
                        "A current source changes delivery readiness or the accountable owner.",
                    ],
                    people: [],
                    metrics: [],
                },
                {
                    title: "Harbor Gate",
                    openQuestions: [
                        "May Harbor Gate start taking the high-value arrivals without an escort?",
                    ],
                    watches: [],
                    keywords: ["Harbor", "Gate"],
                    decisionChangers: [
                        "A current source changes delivery readiness or the accountable owner.",
                    ],
                    people: [],
                    metrics: [],
                },
                {
                    title: "Elm corridor",
                    openQuestions: [
                        "Should Elm corridor customers still be promised collection before lunch?",
                    ],
                    watches: [],
                    keywords: ["Elm", "corridor"],
                    decisionChangers: [
                        "A current source changes delivery readiness or the accountable owner.",
                    ],
                    people: [],
                    metrics: [],
                },
            ]);
            const { documents, lane } = await lexicalTopicCandidateProvider.retrieve(query, {
                ...resolved,
                actor,
                week: manifest.week,
                cutoff: manifest.cutoff,
                goals: [],
                fixedIds: new Set(manifest.fixed.map(source => source.id)),
            });
            expect(documents).toHaveLength(50);
            expect(new Set(documents.map(source => source.id)).size).toBe(50);
            expect(lane).toEqual(["doc:92@122", "doc:88@117", "doc:83@111"]);
            expect(requestedVersions.slice(0, 3)).toEqual(["122", "117", "111"]);
            expect(requestedVersions).toHaveLength(50);
            expect(requestedVersions).not.toContain("194");
            expect(requestedVersions).not.toContain("195");
            expect(loadedBytes).toBeGreaterThan(0);
            expect(loadedBytes).toBeLessThanOrEqual(2000000);
            for (const expected of historicalSources) {
                const offered = documents.find(source => source.id === expected.id);
                expect(offered).toMatchObject(expected);
                expect(canonicalTextHash(offered!.text)).toBe(expected.hash);
            }
            const versions = await query(
                `SELECT DISTINCT ON(document_id) document_id::text AS id,id::text AS version
                 FROM pdr_ai_v2_document_versions WHERE document_id=ANY($1::bigint[])
                 AND created_at<=$2::timestamptz ORDER BY document_id,created_at DESC,id DESC`,
                [historicalSources.map(source => source.id), manifest.cutoff]
            );
            expect(versions).toEqual(historicalSources.map(({ id, version }) => ({ id, version })));
        });
    }, 30000);
});
