/**
 * Growth review harness: a Drizzle client on the reviewer's own, already
 * migrated database (ls_growth_review). Unlike founderWeeklyReview/testDb it
 * never CREATEs or DROPs a database, so it cannot touch anyone else's.
 */
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

import * as coreSchema from "@launchstack/store/schema";
import * as featuresSchema from "@launchstack/pipelines/schema";
import { company } from "@launchstack/store/schema";
import { configureDatabase, type DbClient } from "@launchstack/store/client";

export const REVIEW_DB_URL =
    process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:5432/ls_growth_review";

export const describeReviewDb = REVIEW_DB_URL.includes("/ls_growth_review")
    ? describe
    : describe.skip;

export interface ReviewDb {
    db: DbClient;
    client: postgres.Sql;
    close(): Promise<void>;
}

export function openReviewDb(): ReviewDb {
    if (!REVIEW_DB_URL.includes("/ls_growth_review"))
        throw new Error("Growth review tests only run against ls_growth_review");
    const client = postgres(REVIEW_DB_URL, { max: 4 });
    const db = drizzle(client, { schema: { ...coreSchema, ...featuresSchema } }) as DbClient;
    configureDatabase(db);
    return { db, client, close: () => client.end({ timeout: 5 }) };
}

/** A fresh workspace per test, so tests never see each other's rows. */
export async function newCompany(db: DbClient, name: string): Promise<bigint> {
    const [row] = await db
        .insert(company)
        .values({
            name: `${name} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            numberOfEmployees: "5",
        })
        .returning();
    return BigInt(row!.id);
}
