import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
export const MIGRATION = "apps/web/drizzle/20261123171354_vantage_topic_first.sql";
const SHA256 = "43bcbca5b25a24e1cc611a2cc616fea4c39b2ae68c0d49225c0b241d33c754af";
export function extractReviewedGuardDDL(body, path = MIGRATION) {
    const normalized = body.replace(/\r\n/g, "\n");
    if (path !== MIGRATION || createHash("sha256").update(normalized).digest("hex") !== SHA256)
        throw new Error("Unreviewed authority migration");
    const marker = "-- VANTAGE AUTHORITY OBJECTS\n";
    const boundary = normalized.indexOf(marker);
    if (boundary < 0) throw new Error("Missing authority object boundary");
    return {
        guardDDL: normalized.slice(boundary + marker.length),
        ddlRemainder: normalized.slice(0, boundary),
    };
}

export const REVIEWED_MIGRATIONS = {
    "packages/store/drizzle/20261205203949_document_digest_sources.sql":
        "0e0fd42566eba354fc3637eb3a9a72ebfaf69784efee7c86d5e0f171e3489329",
    "packages/store/drizzle/20261205233214_document_digest_managed_formats.sql":
        "852e4c9ca002fe8aeec54b72982b77d3b6934eb15577ee27bf306d15a27ea379",
    "apps/web/drizzle/20261123171354_vantage_topic_first.sql":
        "43bcbca5b25a24e1cc611a2cc616fea4c39b2ae68c0d49225c0b241d33c754af",
    "apps/web/drizzle/20261129075212_vantage_authority_batch_context_inserts.sql":
        "cbebf86e12ff7edf52e7f0666ce8f38663d39311e7ad646a39aa2a5c03c72274",
    "apps/web/drizzle/20261205041432_vantage_task_outcomes_and_claim_refusals.sql":
        "5749f1f42a8fdb9127bf45edeed3c7ab0df9e28d03e06eb9f796c7cca81f1eb9",
    "apps/web/drizzle/20261205080000_vantage_document_authority_fence.sql":
        "fe44861fc7f8978e4f23454084cde334242d64d4e05fb32ecbe1e7b269337185",
    "apps/web/drizzle/20261205212816_digest_scan_cursor.sql":
        "9d5d27cd7e487358b3c33fc8198aefbe21f03209403a4fa69e28b1c6f0a7643e",
};
export function extractGuardMigration(body, path) {
    const normalized = body.replace(/\r\n/g, "\n");
    if (createHash("sha256").update(normalized).digest("hex") !== REVIEWED_MIGRATIONS[path])
        throw new Error("Unreviewed guard migration: " + path);
    if (path === MIGRATION) return extractReviewedGuardDDL(normalized, path);
    const statements = normalized.split("--> statement-breakpoint");
    const isGuard = statement =>
        /^(?:--[^\n]*\n|\s)*(?:CREATE (?:OR REPLACE )?(?:FUNCTION|TRIGGER)|DROP (?:FUNCTION|TRIGGER))\b/.test(
            statement
        );
    return {
        guardDDL: statements.filter(isGuard).join("\n"),
        ddlRemainder: statements.filter(statement => !isGuard(statement)).join("\n"),
    };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [mode, path] = process.argv.slice(2);
    if (!["--emit", "--ddl-remainder"].includes(mode) || process.argv.length > 4)
        throw new Error("Usage: --emit|--ddl-remainder [migration]");
    if (mode === "--emit") {
        for (const reviewed of Object.keys(REVIEWED_MIGRATIONS))
            process.stdout.write(
                extractGuardMigration(readFileSync(reviewed, "utf8"), reviewed).guardDDL + "\n"
            );
    } else {
        const body = readFileSync(path, "utf8");
        process.stdout.write(
            REVIEWED_MIGRATIONS[path] ? extractGuardMigration(body, path).ddlRemainder : body
        );
    }
}
