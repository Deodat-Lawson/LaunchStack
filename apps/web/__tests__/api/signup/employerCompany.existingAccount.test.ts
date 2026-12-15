/**
 * Creating a workspace from /signup when the login already has an account.
 *
 * One login has one `users` row (unique on `userId`). The route used to insert
 * a second one for anyone signed in, so an existing member who created a
 * workspace there got a duplicate-key error and left an empty workspace
 * behind. It now adds the workspace to the row they have.
 */

jest.mock("~/server/db", () => ({
    db: jest.requireActual("../../helpers/fake-db").fakeDb.db,
}));
jest.mock("~/lib/require-workspace-context", () => ({
    requireAuthIdentity: jest.fn(async () => ({ success: true, data: { authUserId: "user-x" } })),
}));
jest.mock("~/lib/credits", () => ({ ensureTokenAccount: jest.fn(async () => undefined) }));
jest.mock("~/server/deployment", () => ({ isCloudDeployment: () => true }));

import { company } from "@launchstack/store/schema";

import { POST } from "~/app/api/signup/employerCompany/route";
import { ACTIVE_WORKSPACE_COOKIE } from "~/lib/active-workspace";
import { userCompanyMemberships, users } from "~/server/db/schema";

import { fakeDb } from "../../helpers/fake-db";

function request(): Request {
    return new Request("http://localhost/api/signup/employerCompany", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Amy", email: "amy@example.com", companyName: "Acme 2" }),
    });
}

function activeWorkspaceCookie(response: Response): string | undefined {
    const header = response.headers.get("set-cookie") ?? "";
    const match = new RegExp(`${ACTIVE_WORKSPACE_COOKIE}=([^;]+)`).exec(header);
    return match?.[1];
}

beforeEach(() => {
    fakeDb.reset();
    fakeDb.onSelect(company, []);
    fakeDb.onReturning(company, [{ id: 42 }]);
});

describe("POST /api/signup/employerCompany for a login that already has an account", () => {
    it("adds the workspace to the existing account instead of a second user row", async () => {
        fakeDb.onSelect(users, [{ id: 7 }]);
        fakeDb.onSelect(userCompanyMemberships, [{ status: "active" }]);

        const response = await POST(request());

        expect(response.status).toBe(200);
        expect(fakeDb.insertedInto(users)).toHaveLength(0);
        expect(fakeDb.insertedInto(company)).toEqual([expect.objectContaining({ name: "Acme 2" })]);
        expect(fakeDb.insertedInto(userCompanyMemberships)).toEqual([
            { userId: BigInt(7), companyId: BigInt(42), role: "owner", status: "active" },
        ]);
        expect(activeWorkspaceCookie(response)).toBe("42");
    });

    it("refuses while every membership is waiting for approval, before writing anything", async () => {
        fakeDb.onSelect(users, [{ id: 7 }]);
        fakeDb.onSelect(userCompanyMemberships, [{ status: "pending" }]);

        const response = await POST(request());

        expect(response.status).toBe(403);
        expect(fakeDb.insertedInto(company)).toHaveLength(0);
        expect(fakeDb.insertedInto(userCompanyMemberships)).toHaveLength(0);
    });
});

describe("POST /api/signup/employerCompany for a new login", () => {
    it("creates the account, the workspace and the owner membership", async () => {
        fakeDb.onSelect(users, []);
        fakeDb.onReturning(users, [{ id: 9 }]);

        const response = await POST(request());

        expect(response.status).toBe(200);
        expect(fakeDb.insertedInto(users)).toEqual([
            expect.objectContaining({ userId: "user-x", companyId: BigInt(42), name: "Amy" }),
        ]);
        expect(fakeDb.insertedInto(userCompanyMemberships)).toEqual([
            { userId: BigInt(9), companyId: BigInt(42), role: "owner", status: "active" },
        ]);
        expect(activeWorkspaceCookie(response)).toBe("42");
    });

    it("joins the row a simultaneous first click wrote rather than failing", async () => {
        // First read: no account yet. The insert then loses the race (nothing
        // returned), and the second read finds the winner's row.
        fakeDb.onSelect(users, [], [{ id: 11 }]);
        fakeDb.onReturning(users, []);

        const response = await POST(request());

        expect(response.status).toBe(200);
        expect(fakeDb.insertedInto(userCompanyMemberships)).toEqual([
            { userId: BigInt(11), companyId: BigInt(42), role: "owner", status: "active" },
        ]);
    });
});
