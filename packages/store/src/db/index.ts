import postgres, { type Sql } from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

import * as schema from "./schema";
import type { DbConfig } from "./config";
export type { DbConfig } from "./config";
import { createSlot } from "@launchstack/runtime";

export { pgVector } from "./pgVector";
export * as schema from "./schema";

/**
 * Drizzle client bound to our full schema. Call sites can `engine.db.select(...)`,
 * `engine.db.insert(...)`, etc. — the usual postgres-js-backed surface.
 */
export type DbClient = ReturnType<typeof drizzle<typeof schema>>;

/**
 * Raw postgres.js client, exposed for rare cases where drizzle's query builder
 * is not the right tool (e.g. LISTEN/NOTIFY, COPY, hand-rolled SQL).
 */
export type SqlClient = Sql;

export interface Db {
    /** Drizzle query builder + execute(). */
    db: DbClient;
    /** Underlying postgres.js client — use sparingly. */
    client: SqlClient;
    /** Closes the underlying connection pool. */
    close: () => Promise<void>;
}

/**
 * Build a DB client from a config slice. Consumers outside the monorepo call
 * this directly; inside the monorepo, apps/web reaches it through
 * createEngine + getEngine().
 */
export const DEFAULT_STATEMENT_TIMEOUT_MS = 120_000;
export const DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;

function timeoutSetting(value: number | undefined, fallback: number, name: string): number {
    const ms = value ?? fallback;
    if (!Number.isSafeInteger(ms) || ms < 0) {
        throw new Error(`[@launchstack/store] ${name} must be a whole number of ms, 0 or more`);
    }
    return ms;
}

export function createDb(config: DbConfig): Db {
    const client = postgres(config.url, {
        max: config.maxConnections ?? 10,
        // Sent as startup parameters, so they hold for every session in the
        // pool from its first statement.
        connection: {
            statement_timeout: timeoutSetting(
                config.statementTimeoutMs,
                DEFAULT_STATEMENT_TIMEOUT_MS,
                "statementTimeoutMs"
            ),
            idle_in_transaction_session_timeout: timeoutSetting(
                config.idleInTransactionTimeoutMs,
                DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS,
                "idleInTransactionTimeoutMs"
            ),
        },
    });
    const db = drizzle(client, { schema });
    return {
        db,
        client,
        close: () => client.end({ timeout: 5 }),
    };
}

/**
 * Extract rows from db.execute() result (postgres.js returns an array directly).
 * Lifted from the former app-side helper so consumers get the same ergonomics.
 */
export function toRows<T>(result: unknown): T[] {
    return (Array.isArray(result) ? result : []) as T[];
}

// ────────────────────────────────────────────────────────────────────────────
// Module-level DbClient slot — populated by createEngine so subsystems that
// live in core can use getDb() without the caller threading the client.
// Call sites that can reach the Engine directly should prefer engine.db over
// getDb() — the singleton exists specifically for library-internal modules
// that were ported from environments where db was a global.
// ────────────────────────────────────────────────────────────────────────────

const dbSlot = createSlot<DbClient>("db/client");

export function configureDatabase(db: DbClient): void {
    dbSlot.set(db);
}

export function getDb(): DbClient {
    const db = dbSlot.get();
    if (!db) {
        throw new Error(
            "[@launchstack/adapters/db] No DbClient registered. The host must call createEngine(config) (or configureDatabase(db) directly) before any subsystem that uses getDb()."
        );
    }
    return db;
}
