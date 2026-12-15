/**
 * The signup route on a real, migrated database: the unique key on
 * `users.userId`, the transaction and `ON CONFLICT DO NOTHING` are Postgres's
 * behaviour, which the fake client in the unit test cannot show.
 *
 * Runs where LAUNCHSTACK_TEST_DATABASE_URL or DATABASE_URL names a local test
 * server (CI's check job sets DATABASE_URL); skips otherwise.
 */

import { randomUUID } from "node:crypto";

import { eq, inArray } from "drizzle-orm";

import { createDb, type Db, type DbClient } from "@launchstack/store/client";
import { company } from "@launchstack/store/schema";

import { POST } from "~/app/api/signup/employerCompany/route";
import { userCompanyMemberships, users } from "~/server/db/schema";

import {
    createFounderWeeklyReviewTestDatabase,
    type FounderWeeklyReviewTestDatabase,
} from "../../founderWeeklyReview/testDb";

let mockActiveDb: DbClient | null = null;
let mockAuthUserId = "";
jest.mock("~/server/db", () => ({
    get db() {
        if (!mockActiveDb) throw new Error("test database not ready");
        return mockActiveDb;
    },
}));
jest.mock("~/lib/require-workspace-context", () => ({
    requireAuthIdentity: jest.fn(async () => ({
        success: true,
        data: { authUserId: mockAuthUserId },
    })),
}));
jest.mock("~/lib/credits", () => ({ ensureTokenAccount: jest.fn(async () => undefined) }));
jest.mock("~/server/deployment", () => ({ isCloudDeployment: () => true }));

const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

function request(companyName: string): Request {
    return new Request("http://localhost/api/signup/employerCompany", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Amy", email: "amy@example.com", companyName }),
    });
}

describeDb("POST /api/signup/employerCompany on Postgres", () => {
    jest.setTimeout(120_000);

    let fixture: FounderWeeklyReviewTestDatabase;
    let connection: Db;

    beforeAll(async () => {
        fixture = await createFounderWeeklyReviewTestDatabase();
        const url = new URL(
            (process.env.LAUNCHSTACK_TEST_DATABASE_URL ?? process.env.DATABASE_URL)!
        );
        url.pathname = `/${fixture.databaseName}`;
        // Several connections, so two requests really do run side by side.
        connection = createDb({ url: url.toString(), maxConnections: 4 });
        mockActiveDb = connection.db;
    });

    afterAll(async () => {
        mockActiveDb = null;
        await connection?.close();
        await fixture?.close();
    });

    beforeEach(() => {
        mockAuthUserId = `login-${randomUUID()}`;
    });

    it("gives an existing account a second workspace on the row it already has", async () => {
        const [first] = await fixture.db
            .insert(company)
            .values({ name: `First ${mockAuthUserId}`, numberOfEmployees: "1" })
            .returning({ id: company.id });
        const [account] = await fixture.db
            .insert(users)
            .values({
                userId: mockAuthUserId,
                companyId: BigInt(first!.id),
                name: "Amy",
                email: "amy@example.com",
            })
            .returning({ id: users.id });
        await fixture.db.insert(userCompanyMemberships).values({
            userId: BigInt(account!.id),
            companyId: BigInt(first!.id),
            role: "owner",
            status: "active",
        });

        const response = await POST(request(`Second ${mockAuthUserId}`));

        expect(response.status).toBe(200);
        const rows = await fixture.db
            .select({ id: users.id, companyId: users.companyId })
            .from(users)
            .where(eq(users.userId, mockAuthUserId));
        // Still one row, still defaulting to the first workspace.
        expect(rows).toEqual([{ id: account!.id, companyId: BigInt(first!.id) }]);
        const [second] = await fixture.db
            .select({ id: company.id })
            .from(company)
            .where(eq(company.name, `Second ${mockAuthUserId}`));
        expect(second).toBeDefined();
        const memberships = await fixture.db
            .select({
                companyId: userCompanyMemberships.companyId,
                role: userCompanyMemberships.role,
            })
            .from(userCompanyMemberships)
            .where(eq(userCompanyMemberships.userId, BigInt(account!.id)));
        expect(memberships).toHaveLength(2);
        expect(memberships).toContainEqual({ companyId: BigInt(second!.id), role: "owner" });
        expect(response.headers.get("set-cookie")).toContain(`=${second!.id}`);
    });

    it("lets two first clicks at once both succeed on one account", async () => {
        const names = [`Race A ${mockAuthUserId}`, `Race B ${mockAuthUserId}`];

        const responses = await Promise.all(names.map(name => POST(request(name))));

        expect(responses.map(r => r.status)).toEqual([200, 200]);
        const rows = await fixture.db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.userId, mockAuthUserId));
        expect(rows).toHaveLength(1);
        const created = await fixture.db
            .select({ id: company.id })
            .from(company)
            .where(inArray(company.name, names));
        expect(created).toHaveLength(2);
        const memberships = await fixture.db
            .select({ companyId: userCompanyMemberships.companyId })
            .from(userCompanyMemberships)
            .where(eq(userCompanyMemberships.userId, BigInt(rows[0]!.id)));
        expect(memberships.map(m => m.companyId).sort()).toEqual(
            created.map(c => BigInt(c.id)).sort()
        );
    });
});
