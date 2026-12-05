// node scripts/dev/with-vantage-test-postgres.mjs <executable> [args...]
// Run the child in its current directory against a fresh, migrated fixture.
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error("Expected a test executable and its arguments");
const migrate = fileURLToPath(new URL("../../packages/store/scripts/migrate.mjs", import.meta.url));
const password = "vantage_port_disposable";
const template = "vantage_schema_fixture";
const docker = (...args) =>
    execFileSync("docker", args, {
        encoding: "utf8",
        windowsHide: true,
        env: { ...process.env, POSTGRES_PASSWORD: password },
    }).trim();
function run(executable, args, env) {
    return new Promise((resolve, reject) => {
        const child = spawn(executable, args, { env, stdio: "inherit", windowsHide: true });
        child.once("error", reject);
        child.once("close", code => resolve(code ?? 1));
    });
}

const id = docker(
    "run", "--detach", "--rm", "--pull=never", "--label", "launchstack.fixture=vantage-tests",
    "--publish", "127.0.0.1::5432", "--env", "POSTGRES_PASSWORD", "--env", `POSTGRES_DB=${template}`,
    "pgvector/pgvector:pg17"
);
if (!/^[a-f\d]{64}$/.test(id)) throw new Error("Expected a new disposable container ID");
try {
    const binding = /^127\.0\.0\.1:(\d+)$/.exec(docker("port", id, "5432/tcp"));
    if (!binding) throw new Error("Expected a loopback-only disposable PostgreSQL binding");
    const port = binding[1];
    const url = name => `postgres://postgres:${password}@127.0.0.1:${port}/${name}`;
    for (let i = 0; ; i++) {
        try {
            docker("exec", id, "pg_isready", "--quiet", "--host=127.0.0.1", "--username=postgres");
            break;
        } catch (error) {
            if (i >= 59) throw error;
            await delay(500);
        }
    }
    const migrationEnv = { ...process.env, MIGRATE_DATABASE_URL: url(template), DATABASE_URL: url(template) };
    for (const set of ["engine", "product"]) {
        if (await run(process.execPath, [migrate, `--set=${set}`, "--no-env-file"], migrationEnv))
            throw new Error(`Disposable ${set} migration failed`);
    }
    const names = {
        DATABASE_URL: "vantage_web_tests",
        VANTAGE_PACKAGE_TEST_DATABASE_URL: "vantage_packages_test",
        VANTAGE_ATTEMPT_PG_URL: "vantage_followup_concurrency",
        VANTAGE_WEEKLY_SLICE_PG_URL: "vantage_weekly_slice_contract",
        VANTAGE_TOPIC_FIRST_PARITY_DATABASE_URL: "vantage_topic_fixture",
        VANTAGE_PRODUCTION_PG_URL: "vantage_action_integrity_fixture",
    };
    const env = { ...process.env, VANTAGE_TEST_PG_PORT: port };
    for (const [key, name] of Object.entries(names)) {
        docker("exec", id, "createdb", "--username=postgres", `--template=${template}`, name);
        env[key] = url(name);
    }
    for (const key of ["MIGRATE_DATABASE_URL", "LAUNCHSTACK_TEST_DATABASE_URL", "TEST_DATABASE_URL"])
        env[key] = env.DATABASE_URL;
    console.log(`Disposable PostgreSQL is ready on 127.0.0.1:${port}`);
    process.exitCode = await run(command, args, env);
} finally {
    docker("stop", id);
}
