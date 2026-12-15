import { bigint, integer, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { pgTable } from "@launchstack/store/schema/helpers";
import { documentVersions } from "@launchstack/store/schema";

export const vantageDigestWork = pgTable(
    "vantage_digest_work",
    {
        versionId: bigint("version_id", { mode: "bigint" })
            .notNull()
            .references(() => documentVersions.id, { onDelete: "cascade" }),
        contentHash: text("content_hash").notNull(),
        leaseToken: uuid("lease_token"),
        nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull(),
        attempts: integer("attempts").notNull(),
    },
    t => ({ identity: primaryKey({ columns: [t.versionId, t.contentHash] }) })
);
