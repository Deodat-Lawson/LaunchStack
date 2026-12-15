import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

// Run the actual eval suite in a separate Jest instance. Intercept fetch before
// loading it so a regression can never send the synthetic credential outside
// this process, and reject any attempt to consult a secret dotfile.
const probe = `
const fs = require("node:fs");
let requests = 0;
const existsSync = fs.existsSync;
fs.existsSync = path => {
    if (String(path).endsWith(".env")) throw new Error("unexpected credential lookup");
    return existsSync(path);
};
globalThis.fetch = async () => {
    requests++;
    return new Response('{"error":{"message":"offline opt-in probe"}}', { status: 401 });
};
require("jest").runCLI({
    runInBand: true,
    runTestsByPath: true,
    _: ["__tests__/server/mindmap-embedding-quality.test.ts"],
    $0: "jest",
    silent: true,
}, [process.cwd()]).then(({ results }) => {
    console.log("OPT_IN_RESULT " + JSON.stringify({
        requests,
        tests: results.numTotalTests,
        skipped: results.numPendingTests,
        failed: results.numFailedTests,
    }));
}).catch(error => { console.error(error.message); process.exitCode = 1; });
`;

it.each([undefined, "0"])(
    "makes no request with a usable-looking key and RUN_LIVE_EMBEDDING_EVAL=%s",
    flag => {
        const env: NodeJS.ProcessEnv = { NODE_ENV: "test" };
        for (const key of [
            "PATH",
            "SystemRoot",
            "SYSTEMDRIVE",
            "WINDIR",
            "TEMP",
            "TMP",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
        ]) {
            if (process.env[key]) env[key] = process.env[key];
        }
        Object.assign(env, {
            CI: "true",
            SKIP_ENV_VALIDATION: "1",
            OPENAI_API_KEY: "sk-proj-synthetic-opt-in-regression-credential",
            EMBEDDING_API_KEY: "sk-proj-synthetic-opt-in-regression-credential",
            EMBEDDING_API_BASE_URL: "https://provider.invalid/v1",
            EMBEDDING_INDEX: "legacy-openai-1536",
        });
        if (flag !== undefined) env.RUN_LIVE_EMBEDDING_EVAL = flag;
        const output = execFileSync(process.execPath, ["-e", probe], {
            cwd: resolve(__dirname, "../.."),
            env,
            encoding: "utf8",
            timeout: 60_000,
            stdio: ["ignore", "pipe", "pipe"],
        });
        const line = output.split("\n").find(value => value.startsWith("OPT_IN_RESULT "));
        expect(line).toBeDefined();
        expect(JSON.parse(line!.slice("OPT_IN_RESULT ".length))).toEqual({
            requests: 0,
            tests: 3,
            skipped: 3,
            failed: 0,
        });
    },
    65_000
);
