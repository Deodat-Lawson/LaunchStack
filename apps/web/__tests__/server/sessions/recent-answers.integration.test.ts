/**
 * GET /api/workspace/sessions/recent-answers, against Postgres: the signed-in
 * person's own finished answers in the active workspace, newest first, each
 * with the question just before it. A teammate's chat, another workspace's,
 * and answers that failed, stopped or say nothing are never offered.
 */
import { randomUUID } from "node:crypto";

import { company } from "@launchstack/store/schema";
import type { DbClient } from "@launchstack/store/client";

import { workspaceSessionMessages, workspaceSessions } from "~/server/db/schema/workspace-sessions";

import {
    createFounderWeeklyReviewTestDatabase,
    type FounderWeeklyReviewTestDatabase,
} from "../../founderWeeklyReview/testDb";

let mockDb: DbClient | undefined;
jest.mock("~/server/engine", () => ({
    getEngine: () => {
        if (!mockDb) throw new Error("test database not ready");
        return { db: mockDb };
    },
}));
jest.mock("~/env", () => ({ env: { server: {}, client: {} } }));

let mockCaller = { companyId: 0n, authUserId: "me" };
jest.mock("~/lib/require-workspace-context", () => ({
    requireWorkspaceContext: jest.fn(async () => ({ success: true, data: mockCaller })),
}));

import { GET } from "~/app/api/workspace/sessions/recent-answers/route";
import { listRecentAnswers } from "~/server/sessions/recent-answers";

const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

type Turn = {
    role: "user" | "assistant";
    text: string;
    at: string;
    metadata?: Record<string, unknown>;
};

describeDb("recent Chat answers (integration)", () => {
    jest.setTimeout(120_000);
    let database: FounderWeeklyReviewTestDatabase | undefined;
    let workspace: bigint;
    let otherWorkspace: bigint;

    async function chat(companyId: bigint, userId: string, turns: Turn[]): Promise<string> {
        const id = randomUUID();
        const db = database!.db;
        await db.insert(workspaceSessions).values({
            id,
            companyId,
            userId,
            title: turns[0]?.text.slice(0, 40) ?? "chat",
            messageCount: turns.length,
            lastMessageAt: new Date(turns.at(-1)!.at),
            createdAt: new Date(turns[0]!.at),
            updatedAt: new Date(turns.at(-1)!.at),
        });
        await db.insert(workspaceSessionMessages).values(
            turns.map((turn, seq) => ({
                sessionId: id,
                seq,
                role: turn.role,
                text: turn.text,
                createdAt: new Date(turn.at),
                metadata: (turn.metadata ?? null) as never,
            }))
        );
        return id;
    }

    let mine: string;
    let older: string;

    beforeAll(async () => {
        database = await createFounderWeeklyReviewTestDatabase();
        mockDb = database.db;
        const rows = await database.db
            .insert(company)
            .values([
                { name: "PickBot", numberOfEmployees: "5" },
                { name: "Elsewhere", numberOfEmployees: "5" },
            ])
            .returning();
        workspace = BigInt(rows[0]!.id);
        otherWorkspace = BigInt(rows[1]!.id);
        mockCaller = { companyId: workspace, authUserId: "me" };

        mine = await chat(workspace, "me", [
            {
                role: "user",
                text: "[Source: Plan.pdf](#launchstack-source-d12) Who do i sell to",
                at: "2026-11-27T01:02:00Z",
            },
            {
                role: "assistant",
                text: "You sell to 3PL providers and returns processors.",
                at: "2026-11-27T01:02:30Z",
                metadata: { id: "answer-who", status: "complete" },
            },
            { role: "user", text: "what do i sell", at: "2026-11-27T01:03:00Z" },
            {
                role: "assistant",
                text: "You sell PickBot.",
                at: "2026-11-27T01:03:30Z",
                metadata: { id: "answer-what", status: "complete" },
            },
            { role: "user", text: "and the price?", at: "2026-11-27T01:04:00Z" },
            {
                role: "assistant",
                text: "Something went wrong.",
                at: "2026-11-27T01:04:30Z",
                metadata: { id: "answer-failed", status: "error" },
            },
            { role: "user", text: "try again", at: "2026-11-27T01:05:00Z" },
            {
                role: "assistant",
                text: "Pro is",
                at: "2026-11-27T01:05:10Z",
                metadata: { id: "answer-stopped", status: "stopped" },
            },
            {
                role: "assistant",
                text: "   ",
                at: "2026-11-27T01:05:20Z",
                metadata: { id: "answer-empty", status: "complete" },
            },
        ]);
        // An answer saved before turns had ids or a status, with no question before it.
        older = await chat(workspace, "me", [
            { role: "assistant", text: "Welcome back.", at: "2026-11-20T09:00:00Z" },
        ]);
        // A teammate's chat in the same workspace, and my chat in another workspace.
        await chat(workspace, "teammate", [
            { role: "user", text: "who buys?", at: "2026-11-28T09:00:00Z" },
            {
                role: "assistant",
                text: "Hotels.",
                at: "2026-11-28T09:00:10Z",
                metadata: { id: "teammate-answer", status: "complete" },
            },
        ]);
        await chat(otherWorkspace, "me", [
            { role: "user", text: "who buys?", at: "2026-11-29T09:00:00Z" },
            {
                role: "assistant",
                text: "Bakeries.",
                at: "2026-11-29T09:00:10Z",
                metadata: { id: "elsewhere-answer", status: "complete" },
            },
        ]);
    });

    afterAll(async () => {
        await database?.close();
    });

    it("lists only my finished answers in this workspace, newest first, each after its question", async () => {
        const res = await GET(
            new Request("http://localhost/api/workspace/sessions/recent-answers")
        );
        expect(res.status).toBe(200);
        expect((await res.json()).answers).toEqual([
            {
                sessionId: mine,
                messageId: "answer-what",
                question: "what do i sell",
                text: "You sell PickBot.",
                createdAt: "2026-11-27T01:03:30.000Z",
            },
            {
                sessionId: mine,
                messageId: "answer-who",
                // The source chip as its name, not the machine link.
                question: "Plan.pdf Who do i sell to",
                text: "You sell to 3PL providers and returns processors.",
                createdAt: "2026-11-27T01:02:30.000Z",
            },
            {
                sessionId: older,
                messageId: "seq-0",
                question: null,
                text: "Welcome back.",
                createdAt: "2026-11-20T09:00:00.000Z",
            },
        ]);
    });

    it("keeps at most 20", async () => {
        const turns: Turn[] = [];
        for (let i = 0; i < 25; i++) {
            const minute = String(i).padStart(2, "0");
            turns.push({ role: "user", text: `question ${i}`, at: `2026-12-01T10:${minute}:00Z` });
            turns.push({
                role: "assistant",
                text: `answer ${i}`,
                at: `2026-12-01T10:${minute}:30Z`,
                metadata: { id: `a${i}`, status: "complete" },
            });
        }
        await chat(workspace, "me", turns);
        const answers = await listRecentAnswers({ companyId: workspace, userId: "me" });
        expect(answers).toHaveLength(20);
        expect(answers[0]).toMatchObject({ messageId: "a24", question: "question 24" });
        expect(answers[19]).toMatchObject({ messageId: "a5", question: "question 5" });
    });
});
