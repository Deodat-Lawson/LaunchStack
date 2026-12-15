/**
 * Company profile speed benchmark. Opt-in (RUN_SPEED_BENCH=1): it never runs
 * in a normal test run or in CI. It writes to the database it is given (build
 * status, source rows, history), so point it at a copy.
 *
 *   RUN_SPEED_BENCH=1 DATABASE_URL=<copy of a database with a built profile> \
 *   BENCH_OUT=<file.json> pnpm exec jest __tests__/bench/company-profile-speed --runInBand
 *
 * Paths timed, each the way its caller runs it:
 *   read      loadCompanyProfile                 GET /api/company/profile (the page and its 2.5 s poll)
 *   refresh   refreshForDocument, source fresh    the worker's per-upload event when nothing new is left to read
 *   rebuild   rebuildProfile, nothing changed     the Rebuild button
 *
 * The model is a stub that counts calls; with every source already read none
 * should be made, so the timings are the builder's own work. A source left
 * failed in the database is retried by every rebuild, as in production; the
 * stub fails it again at once.
 *
 * Every run also records the profile as the read path returns it (with times
 * and build status stripped) so two runs can be compared: BENCH_COMPARE=<an
 * earlier BENCH_OUT> fails the run if the profile differs.
 */
import { readFileSync, writeFileSync } from "node:fs";

import type * as NextServer from "next/server";

jest.mock("next/server", () => ({
    ...jest.requireActual<typeof NextServer>("next/server"),
    after: (fn: () => unknown) => void fn,
}));

import { eq } from "drizzle-orm";

import {
    rebuildProfile,
    refreshForDocument,
    type ProfileBuildPorts,
} from "@launchstack/pipelines/company-metadata";

import { resolveMemberContext } from "~/lib/require-workspace-context";
import { loadCompanyProfile } from "~/server/company-profile/service";
import { db } from "~/server/db";
import { users } from "~/server/db/schema";

const enabled = process.env.RUN_SPEED_BENCH === "1" && !!process.env.DATABASE_URL;
const benchDescribe = enabled ? describe : describe.skip;

const COMPANY_ID = BigInt(process.env.BENCH_COMPANY_ID ?? "50");
const OWNER_EMAIL = process.env.BENCH_USER_EMAIL ?? "owner@launchstack.test";
/** A document whose source row is already read (Launchstack README in the benchmark workspace). */
const FRESH_DOCUMENT_ID = Number(process.env.BENCH_FRESH_DOCUMENT_ID ?? "21");
const READ_N = Number(process.env.BENCH_READ_N ?? "60");
const BUILD_N = Number(process.env.BENCH_BUILD_N ?? "15");
const OUT = process.env.BENCH_OUT ?? "";

function pct(sorted: number[], p: number): number {
    const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return +sorted[i]!.toFixed(1);
}

function summarise(samples: number[]) {
    const s = [...samples].sort((a, b) => a - b);
    return {
        n: s.length,
        p50: pct(s, 50),
        p95: pct(s, 95),
        mean: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(1),
        min: +s[0]!.toFixed(1),
        max: +s[s.length - 1]!.toFixed(1),
    };
}

/** The profile as a reader sees it, without the parts that change on every build. */
function comparable(value: unknown): unknown {
    const volatile = new Set([
        "updatedAt",
        "updated_at",
        "readAt",
        "read_at",
        "generatedAt",
        "generated_at",
        "last_updated",
        "lastUpdated",
        "building",
        "buildStatus",
        "build_status",
        "buildStartedAt",
        "builtAt",
        "buildError",
        "now",
    ]);
    if (Array.isArray(value)) return value.map(comparable);
    if (value && typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
                .filter(([k]) => !volatile.has(k))
                .map(([k, v]) => [k, comparable(v)])
        );
    }
    return value;
}

benchDescribe("company profile speed", () => {
    jest.setTimeout(30 * 60 * 1000);

    let authUserId: string;
    let modelCalls = 0;
    const ports: ProfileBuildPorts = {
        generate: async () => {
            modelCalls++;
            throw new Error("benchmark: the model stub does not answer");
        },
        modelId: "smallExtraction",
    };

    beforeAll(async () => {
        jest.spyOn(console, "log").mockImplementation(() => {});
        jest.spyOn(console, "info").mockImplementation(() => {});
        jest.spyOn(console, "error").mockImplementation(() => {});
        const [owner] = await db
            .select({ userId: users.userId })
            .from(users)
            .where(eq(users.email, OWNER_EMAIL));
        if (!owner) throw new Error(`no user ${OWNER_EMAIL}`);
        authUserId = owner.userId;
    });

    it("times the read, per-upload and rebuild paths", async () => {
        const ctx = async () => (await resolveMemberContext(authUserId, COMPANY_ID))!;
        const time = async (fn: () => Promise<unknown>) => {
            const t0 = performance.now();
            await fn();
            return performance.now() - t0;
        };

        // Settle: one rebuild so every later run starts from the same rows.
        await rebuildProfile(COMPANY_ID, ports, { changedBy: "benchmark" });
        const callsAfterSettle = modelCalls;

        const samples = { read: [] as number[], refresh: [] as number[], rebuild: [] as number[] };
        for (let i = 0; i < 5; i++) await loadCompanyProfile(await ctx());
        for (let i = 0; i < READ_N; i++) {
            const c = await ctx();
            samples.read.push(await time(() => loadCompanyProfile(c)));
        }
        for (let i = 0; i < 2; i++) await refreshForDocument(COMPANY_ID, FRESH_DOCUMENT_ID, ports);
        for (let i = 0; i < BUILD_N; i++) {
            samples.refresh.push(
                await time(() => refreshForDocument(COMPANY_ID, FRESH_DOCUMENT_ID, ports))
            );
        }
        for (let i = 0; i < BUILD_N; i++) {
            samples.rebuild.push(
                await time(() => rebuildProfile(COMPANY_ID, ports, { changedBy: "benchmark" }))
            );
        }

        const profile = comparable(await loadCompanyProfile(await ctx()));
        const report = {
            label: process.env.BENCH_LABEL ?? "",
            timings: {
                read: summarise(samples.read),
                refresh: summarise(samples.refresh),
                rebuild: summarise(samples.rebuild),
            },
            modelCalls: {
                settle: callsAfterSettle,
                timed: modelCalls - callsAfterSettle,
            },
            samples,
            profile,
        };
        if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 2));
        process.stdout.write(
            `\n${JSON.stringify({ timings: report.timings, modelCalls: report.modelCalls }, null, 2)}\n`
        );

        const compareWith = process.env.BENCH_COMPARE;
        if (compareWith) {
            const before = JSON.parse(readFileSync(compareWith, "utf8")) as typeof report;
            const same = JSON.stringify(before.profile) === JSON.stringify(profile);
            process.stdout.write(
                same
                    ? `\nProfile identical to ${compareWith}\n`
                    : `\nProfile differs from ${compareWith}\n`
            );
            expect(profile).toEqual(before.profile);
        }
    });
});
