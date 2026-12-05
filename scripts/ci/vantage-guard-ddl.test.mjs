import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
    MIGRATION,
    extractReviewedGuardDDL,
    extractGuardMigration,
    REVIEWED_MIGRATIONS,
} from "./vantage-guard-ddl.mjs";
test("emits the final filtered AFTER authority guards", () => {
    const body = readFileSync(MIGRATION, "utf8");
    const { guardDDL, ddlRemainder } = extractReviewedGuardDDL(body);
    assert.match(guardDDL, /vantage_authority_update AFTER UPDATE ON pdr_ai_v2_users/);
    assert.match(
        guardDDL,
        /vantage_authority_update AFTER UPDATE ON pdr_ai_v2_user_company_memberships/
    );
    assert.match(guardDDL, /IS DISTINCT FROM/);
    assert.doesNotMatch(guardDDL, /BEFORE INSERT/);
    assert.doesNotMatch(ddlRemainder, /CREATE FUNCTION/);
    assert.throws(() => extractReviewedGuardDDL(body + "-- changed"));
    assert.throws(() => extractReviewedGuardDDL(body, "unreviewed.sql"));
});

test("all current guards are reviewed and seed DML is excluded", () => {
    for (const path of Object.keys(REVIEWED_MIGRATIONS)) {
        const body = readFileSync(path, "utf8");
        const { ddlRemainder } = extractGuardMigration(body, path);
        assert.doesNotMatch(ddlRemainder, /^\s*(INSERT INTO|UPDATE|DELETE FROM|DO \$\$)/m);
        assert.throws(() => extractGuardMigration(body + "-- changed", path));
    }
});

test("reconstruction applies source fences, task outcomes and obsolete function removal", () => {
    const guards = Object.keys(REVIEWED_MIGRATIONS)
        .map(path => extractGuardMigration(readFileSync(path, "utf8"), path).guardDDL)
        .join("\n");
    assert.equal((guards.match(/CREATE TRIGGER vantage_source_fence/g) ?? []).length, 3);
    assert.match(guards, /CREATE TRIGGER vantage_v2_task_outcome_time/);
    assert.match(guards, /CREATE FUNCTION pdr_ai_v2_register_digest_source/);
    assert.match(guards, /CREATE OR REPLACE FUNCTION pdr_ai_v2_register_digest_source/);
    assert.match(guards, /CREATE OR REPLACE FUNCTION pdr_ai_v2_publish_digest_source/);
    assert.match(guards, /DROP FUNCTION pdr_ai_v2_vantage_bump_context_chunk_inserts\(\);/);
});
