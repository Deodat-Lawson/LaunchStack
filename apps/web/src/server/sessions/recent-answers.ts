/**
 * The reader's own recent Chat answers, for pasting one into another tool
 * (Growth's New segments reads who buys from one).
 *
 * Only chats the reader created are read — the same rule as the sidebar's
 * list (`listSessions`): a teammate's chat shared with them is theirs to open,
 * not to have offered here. An answer counts when it finished and says
 * something: not failed, not stopped part-way, not empty (Chat saves an answer
 * once it is done, so one still arriving is never stored as finished).
 */

import { and, desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { RecentChatAnswer } from "~/app/employer/tools/growth/prospects/api";
import { QUOTE_MARKER } from "~/lib/chat-passages";
import { mentionsAsLabels } from "~/lib/source-mentions";
import { db } from "~/server/db";
import { workspaceSessionMessages, workspaceSessions } from "~/server/db/schema";

import type { SessionOwner } from "./repository";

export const RECENT_ANSWERS_LIMIT = 20;

/** A question as the person read it: chips as their names, no machine links. */
function plainQuestion(text: string | null): string | null {
    if (!text) return null;
    return mentionsAsLabels(text).replace(QUOTE_MARKER, "").trim() || null;
}

/** Newest first, at most {@link RECENT_ANSWERS_LIMIT}, each with the question just before it. */
export async function listRecentAnswers(
    owner: SessionOwner,
    limit = RECENT_ANSWERS_LIMIT
): Promise<RecentChatAnswer[]> {
    const answer = workspaceSessionMessages;
    const asked = alias(workspaceSessionMessages, "asked");
    // The nearest earlier user turn in the same chat. Drizzle writes an alias
    // inside raw SQL as its name alone, so the table is named here too.
    const question = sql<string | null>`(
        select ${asked.text} from ${workspaceSessionMessages} as ${sql.identifier("asked")}
        where ${asked.sessionId} = ${answer.sessionId}
          and ${asked.role} = 'user'
          and ${asked.seq} < ${answer.seq}
        order by ${asked.seq} desc
        limit 1
    )`;
    const rows = await db
        .select({
            sessionId: answer.sessionId,
            seq: answer.seq,
            text: answer.text,
            messageId: sql<string | null>`${answer.metadata}->>'id'`,
            createdAt: answer.createdAt,
            question,
        })
        .from(answer)
        .innerJoin(workspaceSessions, eq(workspaceSessions.id, answer.sessionId))
        .where(
            and(
                eq(workspaceSessions.companyId, owner.companyId),
                eq(workspaceSessions.userId, owner.userId),
                eq(answer.role, "assistant"),
                sql`btrim(${answer.text}) <> ''`,
                sql`coalesce(${answer.metadata}->>'status', 'complete') not in ('error', 'stopped', 'streaming')`
            )
        )
        .orderBy(desc(answer.createdAt), desc(answer.id))
        .limit(Math.min(Math.max(limit, 1), RECENT_ANSWERS_LIMIT));

    return rows.map(row => ({
        sessionId: row.sessionId,
        // The turn's own id, as the chat knows it; turns saved before ids had none.
        messageId: row.messageId ?? `seq-${row.seq}`,
        question: plainQuestion(row.question),
        text: row.text,
        createdAt: (row.createdAt instanceof Date
            ? row.createdAt
            : new Date(row.createdAt)
        ).toISOString(),
    }));
}
