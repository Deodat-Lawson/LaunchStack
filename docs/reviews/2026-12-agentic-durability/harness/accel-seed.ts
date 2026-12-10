/**
 * E2E seed + trigger for Accelerators fit scoring (durability review harness; copy into apps/worker/e2e-scratch/ to run).
 *
 *   tsx e2e-scratch/accel-seed.ts seed            -> prints {companyId, userId}
 *   tsx e2e-scratch/accel-seed.ts match <companyId> <userId> <n> [rescore]
 *   tsx e2e-scratch/accel-seed.ts run <companyId> <userId> <runId>
 */
import { getEngine } from "~/server/engine";

async function main() {
    getEngine();
    const [{ db }, schema, cm, svc, access, cat] = await Promise.all([
        import("~/server/db"),
        import("@launchstack/store/schema"),
        import("@launchstack/pipelines/company-metadata"),
        import("~/server/accelerators/service"),
        import("~/server/accelerators/access"),
        import("@launchstack/pipelines/accelerators/db"),
    ]);
    const [cmd, ...args] = process.argv.slice(2);
    if (cmd === "seedmany") {
        const out: unknown[] = [];
        for (let i = 0; i < Number(args[0] ?? 10); i++)
            out.push(await seedOne(`${args[1] ?? "E2E-many"}-${i}`));
        console.log(JSON.stringify(out));
    } else if (cmd === "seed") {
        console.log(JSON.stringify(await seedOne(args[0] ?? "E2E-none")));
    }
    async function seedOne(marker: string) {
        const [row] = await db
            .insert(schema.company)
            .values({ name: `E2E accel ${Date.now()}`, numberOfEmployees: "5" })
            .returning({ id: schema.company.id });
        const companyId = BigInt(row!.id);
        const userId = `e2e-user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const { users, userCompanyMemberships } = await import("~/server/db/schema");
        const [user] = await db
            .insert(users)
            .values({
                name: "E2E Owner",
                email: `${userId}@example.com`,
                userId,
                companyId,
                role: "owner",
                status: "active",
            })
            .returning({ id: users.id });
        await db
            .insert(userCompanyMemberships)
            .values({ userId: user!.id, companyId, role: "owner", status: "active" });
        const metadata = cm.createEmptyMetadata(String(companyId));
        cm.applyFactEdit(metadata, {
            path: "company.description",
            value: `We build climate software for European logistics companies; seed stage, 5 people, B2B SaaS, based in Berlin. Internal marker ${marker}.`,
        });
        await cm.saveProfileLocked(
            companyId,
            () => ({ metadata, diff: { added: [], updated: [], deprecated: [] } }),
            { changedBy: userId }
        );
        return { companyId: companyId.toString(), userId };
    }
    if (cmd === "match") {
        const [companyId, userId, n, rescore] = args;
        const member = await access.resolveAcceleratorMember(
            userId!,
            BigInt(companyId!),
            "documents.edit"
        );
        const catalogue = await cat.listCatalogue();
        const ids = catalogue.slice(0, Number(n ?? 10)).map(({ program }) => program.id);
        const run = await svc.matchPrograms(member, ids, rescore === "rescore");
        console.log(JSON.stringify(run));
    } else if (cmd === "burst") {
        // burst '<json [{companyId,userId}]>' <programs> <gapMs>: concurrent Score clicks in ONE process.
        const pairs = JSON.parse(args[0]!) as { companyId: string; userId: string }[];
        const n = Number(args[1] ?? 10);
        const gap = Number(args[2] ?? 20);
        const catalogue = await cat.listCatalogue();
        const ids = catalogue.slice(0, n).map(({ program }) => program.id);
        const t0 = Date.now();
        const outcomes: string[] = pairs.map(() => "pending");
        const clicks = pairs.map(async ({ companyId, userId }, i) => {
            await new Promise(r => setTimeout(r, i * gap));
            try {
                const member = await access.resolveAcceleratorMember(
                    userId,
                    BigInt(companyId),
                    "documents.edit"
                );
                const run = (await svc.matchPrograms(member, ids, false)) as { id?: string };
                outcomes[i] = `ok run ${run?.id ?? "?"} at ${Date.now() - t0}ms`;
            } catch (error) {
                outcomes[i] =
                    `error ${(error as Error).message.slice(0, 60)} at ${Date.now() - t0}ms`;
            }
        });
        const { sql } = await import("drizzle-orm");
        const probe = async (label: string) => {
            const started = Date.now();
            const answer = await Promise.race([
                db.execute(sql`select 1`).then(() => `answered in ${Date.now() - started}ms`),
                new Promise<string>(r => setTimeout(() => r("NO ANSWER after 3000ms"), 3000)),
            ]);
            return `${label}: ${answer}`;
        };
        const settled = Promise.allSettled(clicks);
        await Promise.race([settled, new Promise(r => setTimeout(r, 20_000))]);
        const probeLine = await probe("select 1 on the same pool after 20s");
        console.log(
            JSON.stringify({ clicks: pairs.length, gapMs: gap, outcomes, probe: probeLine })
        );
    } else if (cmd === "run") {
        const [companyId, userId, runId] = args;
        const member = await access.resolveAcceleratorMember(userId!, BigInt(companyId!));
        console.log(JSON.stringify(await svc.loadAcceleratorRun(member, runId!)));
    }
    process.exit(0);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
