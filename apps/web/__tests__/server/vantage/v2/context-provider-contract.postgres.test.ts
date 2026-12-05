import postgres from "postgres";
import { randomUUID } from "node:crypto";
import {
    lexicalTopicCandidateProvider,
    resolveTopicCandidateInputs,
} from "~/server/vantage/weekly-review-candidate-provider";
import { workspaceGeneralCompanyContext } from "~/server/vantage/v2/company-background";
import { readTaskLedger } from "~/server/vantage/v2/task-ledger";
import type { WeeklyReviewAuthorityActor } from "~/server/vantage/weekly-review-authority";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";

const asOf = "2026-11-30T10:00:00.000Z";
const week = "2026-11-30";
const actor: WeeklyReviewAuthorityActor = {
    companyId: "101",
    userId: "ledger-owner",
    role: "owner",
    canRead: true,
    canMutate: true,
    documentScope: {
        kind: "except",
        deniedCategories: [],
        deniedDocumentIds: [4],
        allowedDocumentIds: [],
    },
};
const fixtureUrl = process.env.VANTAGE_WEEKLY_SLICE_PG_URL;
const pg = fixtureUrl ? describe : describe.skip;

pg("real PostgreSQL Vantage context contracts", () => {
    let sql: ReturnType<typeof postgres>;
    beforeAll(() => {
        const url = new URL(fixtureUrl!);
        if (url.hostname !== "127.0.0.1" || url.pathname !== "/vantage_weekly_slice_contract")
            throw new Error("Disposable Vantage weekly fixture required");
        sql = postgres(fixtureUrl!, { max: 1 });
    });
    afterAll(async () => {
        await sql?.end();
    });

    function run(invoke: (query: WeeklyReviewQuery) => Promise<void>) {
        return sql.begin(async tx => {
            const query: WeeklyReviewQuery = (text, parameters = []) =>
                tx.unsafe(text, parameters as Parameters<typeof tx.unsafe>[1]);
            await invoke(query);
        });
    }

    it("returns only the Workspace General fields with bounded metadata and company audience", () =>
        run(async query => {
            await query(`CREATE TEMP TABLE pdr_ai_v2_company (
                id bigint PRIMARY KEY, description text, industry text, private_notes text
            ) ON COMMIT DROP`);
            await query(
                "INSERT INTO pdr_ai_v2_company VALUES (101,$1,'Logistics','must stay private'),(102,'Other workspace','Other','private')",
                ["路线".repeat(1200)]
            );
            const value = await workspaceGeneralCompanyContext.read(query, {
                companyId: "101",
                asOf,
            });
            expect(value).toMatchObject({
                fields: { industry: "Logistics" },
                source: "workspace-general",
                asOf,
                audience: "company",
            });
            expect(Object.keys(value!.fields).sort()).toEqual(["description", "industry"]);
            expect(Buffer.byteLength(JSON.stringify(value!.fields))).toBeLessThanOrEqual(2000);
        }));

    it("ranks topic and goal candidates while excluding future, restricted and actor-denied documents", () =>
        run(async query => {
            await query(`
                CREATE TEMP TABLE pdr_ai_v2_document (id bigint, title text, category text, creation_key text, company_id bigint) ON COMMIT DROP;
                CREATE TEMP TABLE pdr_ai_v2_document_versions (id bigint, document_id bigint, created_at timestamptz) ON COMMIT DROP;
                CREATE TEMP TABLE pdr_ai_v2_document_settings (document_id bigint, restricted boolean) ON COMMIT DROP;
                CREATE TEMP TABLE pdr_ai_v2_folder_settings (category_id bigint,company_id bigint, visibility text) ON COMMIT DROP;
                CREATE TEMP TABLE pdr_ai_v2_category (id bigint,name text) ON COMMIT DROP;
                CREATE TEMP TABLE pdr_ai_v2_document_context_chunks (id bigint,content text,page_number int,line_start int,version_id bigint,document_id bigint) ON COMMIT DROP;
                CREATE TEMP TABLE pdr_ai_v2_document_version_digests (version_id bigint,document_id bigint,company_id bigint,content_hash text,format_version text,headline text,items jsonb,input_title_hash text) ON COMMIT DROP;
                CREATE TEMP TABLE pdr_ai_v2_document_digest_sources (version_id bigint,revision bigint,content_hash text) ON COMMIT DROP;
                CREATE TEMP TABLE pdr_ai_v2_vantage_personal_topics (id uuid,title text,guidance jsonb,status text,revision int,company_id bigint,owner_id text,created_at timestamptz) ON COMMIT DROP;
                CREATE TEMP TABLE pdr_ai_v2_vantage_personal_topic_watches (topic_id uuid,document_id bigint,company_id bigint,owner_id text) ON COMMIT DROP;
                INSERT INTO pdr_ai_v2_document VALUES (1,'Rollback gate','release','rollback gate',101),(2,'Board notes','general','board notes',101),
                  (3,'Rollback private','release','private',101),(4,'Rollback denied','release','denied',101),(5,'Rollback future','release','future',101);
                INSERT INTO pdr_ai_v2_document_versions SELECT id+20,id,
                  CASE id WHEN 5 THEN '2026-12-01'::timestamptz WHEN 2 THEN '2026-11-28'::timestamptz ELSE '2026-11-27'::timestamptz END
                  FROM pdr_ai_v2_document;
                INSERT INTO pdr_ai_v2_document_settings VALUES (3,true);
                INSERT INTO pdr_ai_v2_document_context_chunks
                  SELECT document_id, repeat(CASE WHEN document_id<>2 THEN 'Rollback gate and evidence. ' ELSE 'General written discussion. ' END,20),1,1,id,document_id
                  FROM pdr_ai_v2_document_versions;
            `);
            await query(
                `INSERT INTO pdr_ai_v2_vantage_personal_topics VALUES ($1,'Release context',
                 '{"openQuestions":["What is the rollback gate?"],"decisionChangers":[],"keywords":[],"people":[],"metrics":[]}',
                 'active',1,101,'ledger-owner',now())`,
                [randomUUID()]
            );
            const baseline = await resolveTopicCandidateInputs(query, actor, asOf, "unavailable");
            expect(baseline.topics).toHaveLength(1);
            const result = await lexicalTopicCandidateProvider.retrieve(query, {
                ...baseline,
                actor,
                week,
                cutoff: asOf,
                goals: ["Rollback evidence"],
                fixedIds: new Set(),
            });
            expect(result.documents.map(({ id, reason }) => ({ id, reason }))).toEqual([
                { id: "1", reason: "question" },
                { id: "2", reason: "recency" },
            ]);
        }));

    it("isolates previous tasks to the owner and orders unresolved work before completed work", () =>
        run(async query => {
            await query(`
                CREATE TEMP TABLE pdr_ai_v2_vantage_weekly_review_runs (
                    id uuid, company_id bigint, owner_id text, week_start date,status text
                ) ON COMMIT DROP;
                CREATE TEMP TABLE pdr_ai_v2_vantage_v2_plans (id uuid, review_id uuid, company_id bigint, owner_id text) ON COMMIT DROP;
                CREATE TEMP TABLE pdr_ai_v2_vantage_v2_tasks (
                    id uuid,plan_id uuid,origin_review_id uuid,status text,assignee_type text,lease_until timestamptz
                ) ON COMMIT DROP;
            `);
            async function insert(
                owner: string,
                company: string,
                when: string,
                status: string,
                origin?: string
            ) {
                const brief = randomUUID();
                const plan = randomUUID();
                const task = randomUUID();
                await query(
                    "INSERT INTO pdr_ai_v2_vantage_weekly_review_runs VALUES ($1,$2,$3,$4,'accepted')",
                    [brief, company, owner, when]
                );
                await query("INSERT INTO pdr_ai_v2_vantage_v2_plans VALUES ($1,$2,$3,$4)", [
                    plan,
                    brief,
                    company,
                    owner,
                ]);
                await query(
                    "INSERT INTO pdr_ai_v2_vantage_v2_tasks VALUES ($1,$2,$3,$4,'owner',NULL)",
                    [task, plan, origin ?? null, status]
                );
                return { taskId: task, briefId: origin ?? brief };
            }
            const done = await insert(actor.userId, actor.companyId, "2026-11-23", "completed");
            const todo = await insert(
                actor.userId,
                actor.companyId,
                "2026-11-16",
                "running",
                randomUUID()
            );
            await insert(actor.userId, actor.companyId, week, "todo");
            await insert("another-owner", actor.companyId, "2026-11-23", "todo");
            await insert(actor.userId, "102", "2026-11-23", "todo");
            await insert(actor.userId, actor.companyId, "2026-11-23", "cancelled");
            expect(await readTaskLedger(query, actor, week, asOf)).toEqual({
                asOf,
                entries: [
                    { ...todo, status: "to_do" },
                    { ...done, status: "done" },
                ],
                truncated: false,
            });
        }));
});
