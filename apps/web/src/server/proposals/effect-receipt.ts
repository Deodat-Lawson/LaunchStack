import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "drizzle-orm";
import { db, toRows } from "~/server/db";

export class GrantsAdapterError extends Error {
    constructor(
        readonly status: number,
        message: string,
        readonly extra = {}
    ) {
        super(message);
    }
}

type WorkerActor = {
    orgId: string;
    userId: string;
    runId?: string;
    stepId?: string;
    leaseToken?: string;
};

/** The dispatch row lock orders external-effect admission against worker takeover.
 * Release the lock before making a network call so heartbeats can still renew the lease.
 * The admitted call may finish after takeover. Its successor reads the same receipt.
 */
export async function withEffectReceipt<T>(
    actor: WorkerActor,
    callKey: string,
    input: unknown,
    perform: () => Promise<T>
): Promise<T> {
    const { runId, stepId, leaseToken } = actor;
    if (!runId || !stepId || !leaseToken)
        throw new GrantsAdapterError(409, "A current worker lease is required");
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const key = sql`run_id=${runId} AND step_key=${stepId} AND call_key=${callKey}`;
    const inserted = await db.transaction(async tx => {
        const owned = toRows(
            await tx.execute(sql`SELECT j.run_id FROM pdr_ai_v2_proposal_dispatch j
            JOIN pdr_ai_v2_proposal_runs r ON r.id=j.run_id WHERE j.run_id=${runId}
            AND r.company_id=${actor.orgId} AND r.user_id=${actor.userId} AND r.status='running'
            AND j.lease_token=${leaseToken} AND j.lease_until>clock_timestamp() FOR SHARE OF j`)
        );
        if (!owned.length) throw new GrantsAdapterError(409, "This worker no longer owns the run");
        return (
            toRows(
                await tx.execute(sql`INSERT INTO pdr_ai_v2_proposal_platform_calls(run_id,step_key,call_key,fingerprint)
            VALUES(${runId},${stepId},${callKey},${fingerprint}) ON CONFLICT DO NOTHING RETURNING run_id`)
            ).length > 0
        );
    });
    if (!inserted) {
        for (;;) {
            const [row] = toRows<{
                fingerprint: string;
                response: T | { error: string } | null;
                age: number;
            }>(
                await db.execute(sql`SELECT fingerprint,response,extract(epoch FROM now()-created_at)::float8 as age
                    FROM pdr_ai_v2_proposal_platform_calls WHERE ${key}`)
            );
            if (!row || row.fingerprint !== fingerprint)
                throw new GrantsAdapterError(409, "The workflow inputs have changed");
            if (row.response !== null) {
                if (typeof row.response === "object" && "error" in row.response)
                    throw new GrantsAdapterError(502, String(row.response.error));
                return row.response as T;
            }
            if (row.age > 120)
                throw new GrantsAdapterError(
                    409,
                    "Provider call outcome unknown. Review the run before starting another."
                );
            await delay(350);
        }
    }
    let response: T;
    try {
        response = await perform();
    } catch (error) {
        const message = "The workspace provider could not complete this call";
        console.error(
            "[grants] provider failed",
            error instanceof Error ? error.name : "provider error"
        );
        await db.execute(
            sql`UPDATE pdr_ai_v2_proposal_platform_calls SET response=${JSON.stringify({ error: message })}::jsonb WHERE ${key}`
        );
        throw new GrantsAdapterError(502, message);
    }
    await db.execute(
        sql`UPDATE pdr_ai_v2_proposal_platform_calls SET response=${JSON.stringify(response)}::jsonb WHERE ${key}`
    );
    return response;
}
