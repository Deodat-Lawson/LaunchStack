import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";

const migrations = join(__dirname, "../../drizzle");
const tasksAt59 = readFileSync(join(migrations, "20261128051438_vantage_v2.sql"), "utf8")
    .split("--> statement-breakpoint")
    .find(sql => sql.trimStart().startsWith('CREATE TABLE "pdr_ai_v2_vantage_v2_tasks"'))!
    .trimStart()
    .replace(/^CREATE TABLE /, "CREATE TEMP TABLE ");
const upgrade = readFileSync(
    join(migrations, "20261129071748_vantage_v2_owner_todo.sql"),
    "utf8"
).split("--> statement-breakpoint");
const checkViolation = { code: "23514", constraint_name: "vantage_v2_task_status" };

const fixture = process.env.VANTAGE_ATTEMPT_PG_URL;
(fixture ? describe : describe.skip)("V2 owner todo migration", () => {
    let db: ReturnType<typeof postgres>;
    beforeAll(async () => {
        const { protocol, hostname, port, pathname, search } = new URL(fixture!);
        if (
            protocol !== "postgres:" ||
            hostname !== "127.0.0.1" ||
            port !== "55439" ||
            pathname !== "/vantage_followup_concurrency" ||
            search !== ""
        )
            throw new Error(
                "The owner todo migration test requires the disposable Vantage database"
            );
        db = postgres(fixture!, { max: 1, idle_timeout: 0 });
        await db`SET search_path = pg_temp`;
        await db.unsafe(tasksAt59);
    });
    afterAll(async () => {
        await db?.end();
    });
    const addTask = (type: "owner" | "persona", status: string) =>
        db`INSERT INTO pg_temp.pdr_ai_v2_vantage_v2_tasks
           (id, plan_id, topic_id, assignee_type, assignee_id, status, ciphertext)
           VALUES (${randomUUID()}, ${randomUUID()}, 'topic', ${type}, 'fixture', ${status}, 'unchanged')`;

    it("preserves the legacy owner row and permits only owner todo after upgrading", async () => {
        await addTask("owner", "proposed");
        await expect(addTask("owner", "todo")).rejects.toMatchObject(checkViolation);
        await db.begin(async tx => {
            for (const statement of upgrade) await tx.unsafe(statement);
        });
        expect(
            await db`SELECT status, version, ciphertext FROM pg_temp.pdr_ai_v2_vantage_v2_tasks`
        ).toEqual([{ status: "proposed", version: 1, ciphertext: "unchanged" }]);
        await addTask("owner", "todo");
        await addTask("persona", "queued");
        await expect(addTask("persona", "todo")).rejects.toMatchObject(checkViolation);
        await expect(addTask("owner", "unknown")).rejects.toMatchObject(checkViolation);
    });
});
