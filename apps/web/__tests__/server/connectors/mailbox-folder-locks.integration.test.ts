import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq, sql } from "drizzle-orm";
import { category, company, document } from "@launchstack/store/schema";
import type { DbClient } from "@launchstack/store/client";
import { folderGrants, users } from "~/server/db/schema";
import { createFolder, deleteFolder, FolderError } from "~/server/folders";
import {
    closePersonalConnections,
    sweepMailboxOfClosedConnection,
} from "~/server/services/connectors/personal-connections";
import { createFounderWeeklyReviewTestDatabase } from "../../founderWeeklyReview/testDb";

const mockRequestDb = new AsyncLocalStorage<DbClient>();
let mockDefaultDb: DbClient;
jest.mock("~/server/db", () => ({
    get db() {
        return mockRequestDb.getStore() ?? mockDefaultDb;
    },
}));

const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

describeDb("mailbox cleanup and folder deletion lock order", () => {
    jest.setTimeout(120_000);
    let fixture: Awaited<ReturnType<typeof createFounderWeeklyReviewTestDatabase>>;

    beforeAll(async () => {
        fixture = await createFounderWeeklyReviewTestDatabase();
        mockDefaultDb = fixture.db;
    });
    afterAll(async () => {
        await fixture?.close();
    });

    it.each(["offboarding", "late sweep"] as const)(
        "%s locks categories before waiting for a document and serializes a folder delete",
        async operation => {
            const [workspace] = await fixture.db
                .insert(company)
                .values({ name: operation, numberOfEmployees: "1" })
                .returning();
            const companyId = BigInt(workspace!.id);
            const path = "Gmail/owner@example.test";
            await createFolder(companyId, path);
            const [folder] = await fixture.db
                .select()
                .from(category)
                .where(and(eq(category.companyId, companyId), eq(category.name, path)));
            const [owner] = await fixture.db
                .insert(users)
                .values({
                    companyId,
                    name: operation,
                    email: operation + "@example.test",
                    userId: operation,
                })
                .returning();
            await fixture.db.insert(folderGrants).values({
                companyId,
                categoryId: BigInt(folder!.id),
                principalType: "user",
                principalId: owner!.id.toString(),
                level: "manage",
                grantedBy: operation,
            });
            const [doc] = await fixture.db
                .insert(document)
                .values({
                    companyId,
                    category: path,
                    title: operation,
                    url: "https://example.test/mail",
                })
                .returning();
            const holder = await fixture.createSession();
            const cleaner = await fixture.createSession();
            const deleter = await fixture.createSession();
            let cleanup: Promise<unknown> | undefined;
            let deletion: Promise<unknown> | undefined;
            try {
                const [holding] = await holder.db.execute<{ pid: number }>(
                    sql`SELECT pg_backend_pid() AS pid`
                );
                const [cleaning] = await cleaner.db.execute<{ pid: number }>(
                    sql`SELECT pg_backend_pid() AS pid`
                );
                const [deleting] = await deleter.db.execute<{ pid: number }>(
                    sql`SELECT pg_backend_pid() AS pid`
                );
                expect(holding!.pid).not.toBe(cleaning!.pid);
                await holder.db.transaction(async tx => {
                    await tx.select().from(document).where(eq(document.id, doc!.id)).for("update");
                    cleanup = mockRequestDb.run(cleaner.db, () =>
                        operation === "offboarding"
                            ? cleaner.db.transaction(inner =>
                                  closePersonalConnections(inner, companyId, BigInt(owner!.id))
                              )
                            : sweepMailboxOfClosedConnection(companyId, 999999, path)
                    );
                    const deadline = Date.now() + 8_000;
                    let blocked = false;
                    while (Date.now() < deadline) {
                        const [row] = await fixture.db.execute<{ blocked: boolean }>(
                            sql`SELECT ${holding!.pid}::int = ANY(pg_blocking_pids(${cleaning!.pid}::int)) AS blocked`
                        );
                        if (row!.blocked) {
                            blocked = true;
                            break;
                        }
                        await new Promise(resolve => setTimeout(resolve, 10));
                    }
                    expect(blocked).toBe(true);
                    const probe = await tx
                        .transaction(inner =>
                            inner
                                .select()
                                .from(category)
                                .where(eq(category.id, folder!.id))
                                .for("key share", { noWait: true })
                        )
                        .then(
                            () => "available",
                            (error: { code?: string; cause?: { code?: string } }) =>
                                error.cause?.code ?? error.code
                        );
                    expect(probe).toBe("55P03");
                    deletion = mockRequestDb
                        .run(deleter.db, () => deleteFolder(companyId, path))
                        .catch((error: unknown) => error);
                    const deleteDeadline = Date.now() + 8_000;
                    let deleteBlocked = false;
                    while (Date.now() < deleteDeadline) {
                        const [row] = await fixture.db.execute<{ blocked: boolean }>(
                            sql`SELECT ${cleaning!.pid}::int = ANY(pg_blocking_pids(${deleting!.pid}::int)) AS blocked`
                        );
                        if (row!.blocked) {
                            deleteBlocked = true;
                            break;
                        }
                        await new Promise(resolve => setTimeout(resolve, 10));
                    }
                    expect(deleteBlocked).toBe(true);
                });
                expect(await cleanup).toMatchObject({ documents: 1, folders: 1 });
                expect(await deletion).toBeInstanceOf(FolderError);
                expect(await deletion).toMatchObject({ code: "folder_not_found" });
            } finally {
                await Promise.allSettled([cleanup, deletion]);
                await Promise.all([holder.close(), cleaner.close(), deleter.close()]);
            }
        }
    );
});
