import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { db, toRows } from "~/server/db";

let token: string | undefined;

export async function grantsCredential() {
    if (process.env.GRANTS_SERVICE_TOKEN) return process.env.GRANTS_SERVICE_TOKEN;
    if (token) return token;
    const [row] = toRows<{ token: string }>(
        await db.execute(sql`SELECT token FROM pdr_ai_v2_grants_service_credential WHERE id`)
    );
    if (!row?.token) throw new Error("Grants database migration is required");
    token = row.token;
    return token;
}

export async function isGrantsService(request: Request) {
    const header = request.headers.get("authorization");
    if (!header?.startsWith("Bearer ")) return false;
    const received = Buffer.from(header.slice(7));
    const expected = Buffer.from(await grantsCredential());
    return received.length === expected.length && timingSafeEqual(received, expected);
}
