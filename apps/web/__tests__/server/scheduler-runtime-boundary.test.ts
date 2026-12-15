/**
 * Who may reach the whole scheduler (ADR-017).
 *
 * `~/server/scheduler` gives feature code `jobs` and `runs`. The passes, the
 * executor and the operator's reads across workspaces live in
 * `~/server/scheduler/runtime`, and only the files listed here may import it.
 * A subapp that needs something the narrow face lacks should have it added
 * there, on purpose, not reach round it.
 *
 * Every source file of the web app and of the pipelines is read as text, and
 * five ways to the whole scheduler are looked for:
 *
 * - the runtime module named in quotes, by any spelling that resolves to it;
 * - a module name put together at run time that mentions the scheduler;
 * - `createScheduler`, which builds a second whole scheduler from the package;
 * - the name of the slot the runtime keeps its instance in;
 * - `getSchedulerRuntime`, should it ever be handed on under its own name.
 *
 * The files are not parsed. What is looked for is looked for anywhere in a
 * file, comments included, so nothing has to tell a comment from code and no
 * stray quote can hide what follows it. Quoted pieces joined by `+` are read
 * as what they add up to. The price: a comment that quotes the runtime
 * module's path, or says `createScheduler`, fails like code would. Reword it.
 *
 * What cannot be seen this way is a name that only exists at run time and
 * never says "scheduler" where it is used (`import(folder + "/runtime")` with
 * the folder in a variable, `pkg[name]`). That takes intent, and is for
 * review to catch.
 */
import {
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { schedulerClient, type Scheduler } from "@launchstack/scheduler";

import * as door from "~/server/scheduler";
import { getSchedulerRuntime } from "~/server/scheduler/runtime";

// `~/server/scheduler` is opened on a stand-in: the real runtime boots the engine.
jest.mock("~/server/scheduler/runtime", () => {
    const nothing = () => undefined;
    const whole = {
        jobs: { create: nothing },
        runs: { get: nothing },
        executor: { claim: nothing },
        admin: { listJobs: nothing },
        tick: nothing,
        drain: nothing,
        reconcile: nothing,
        backlog: nothing,
        now: nothing,
        registry: {},
        config: {},
    };
    return { getSchedulerRuntime: () => whole };
});

const REPO = path.resolve(__dirname, "../../../..");
const WEB = path.join(REPO, "apps/web");
const WEB_SRC = path.join(WEB, "src");
/** The runtime module, as a path without its extension. */
const RUNTIME_MODULE = path.join(WEB_SRC, "server/scheduler/runtime");
const RUNTIME_FILE = "apps/web/src/server/scheduler/runtime.ts";

/** The trees feature code lives in, from the repository root. */
const SCANNED = ["apps/web/src", "pipelines/src"];

/** Files that may import the runtime, from the repository root. */
const ALLOWED = [
    // The Inngest functions step through the executor.
    "apps/web/src/server/inngest/functions/schedulerRun.ts",
    // Hands subapps the narrow face.
    "apps/web/src/server/scheduler/index.ts",
];

/** The ways to the whole scheduler, as a failure words them. */
const REACHES = {
    names: "names the runtime module",
    computes: "puts a module name together around the scheduler",
    builds: "mentions createScheduler",
    slot: "uses the name of the runtime's slot",
    gets: "mentions getSchedulerRuntime",
} as const;
type Reach = keyof typeof REACHES;
interface Found {
    how: Reach;
    /** The text that gave it away. */
    what: string;
}

/** Who may use each way, besides the runtime module itself. */
const MAY: Record<Reach, readonly string[]> = {
    names: ALLOWED,
    computes: ALLOWED,
    builds: [],
    slot: [],
    gets: ALLOWED,
};

/**
 * Every script under `dir`. Only `node_modules` is left out: a folder whose
 * name starts with a dot (`.well-known`) holds routes like any other.
 */
function sourceFiles(dir: string): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(dir)) {
        if (entry === "node_modules") continue;
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) found.push(...sourceFiles(full));
        else if (/\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry)) found.push(full);
    }
    return found.sort();
}

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v" };

/** The text of a string literal as JavaScript reads it: `\u0072` is an r, `\/` a slash. */
function unescaped(text: string): string {
    if (!text.includes("\\")) return text;
    return text.replace(
        /\\(?:u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\s\S]))/g,
        (_whole, braced?: string, four?: string, two?: string, plain?: string) => {
            const hex = braced ?? four ?? two;
            if (hex !== undefined) {
                return String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff));
            }
            return ESCAPES[plain ?? ""] ?? plain ?? "";
        }
    );
}

/**
 * Every piece of quoted text in a file, wherever it stands. An import, an
 * export-from, `import()`, `require()`, `jest.mock()` and whatever else takes
 * a module by name writes that name in quotes, so it is always among these.
 * More than names comes back (what stands between two strings on one line, a
 * quoted word in a comment); the caller keeps what resolves to the module it
 * guards, and nothing else does.
 */
function quotedIn(text: string): string[] {
    // A backslash at the end of a line carries a string on to the next line.
    const joined = text.replace(/\\\r?\n/g, "");
    // From each quote to the next of its kind on the line. Looking ahead takes
    // nothing, so a stray quote (an apostrophe in JSX text) cannot put the
    // pairing out of step for what follows it.
    const quoted = /(["'`])(?=((?:(?!\1)[^\n])*)\1)/g;
    return [...joined.matchAll(quoted)].map(match => unescaped(match[2]!));
}

/**
 * What quoted pieces joined by `+` add up to, wherever they stand: a name
 * written as `"~/server/scheduler/" + "runtime"` is still that name. Every
 * run of pieces is given, starting at each piece and at every length, for the
 * reason `quotedIn` looks ahead.
 */
function addedUpIn(text: string): string[] {
    const sums: string[] = [];
    const run = /(?=((["'`])(?:(?!\2)[^\n])*\2(?:\s*\+\s*(["'`])(?:(?!\3)[^\n])*\3)+))["'`]/g;
    for (const match of text.replace(/\\\r?\n/g, "").matchAll(run)) {
        const pieces = [...match[1]!.matchAll(/(["'`])((?:(?!\1)[^\n])*)\1/g)].map(piece =>
            unescaped(piece[2]!)
        );
        for (let count = 2; count <= pieces.length; count += 1) {
            sums.push(pieces.slice(0, count).join(""));
        }
    }
    return sums;
}

/** JSON as a tsconfig may be written: with comments, and commas after the last item. */
function parseJsonWithComments(text: string): unknown {
    return JSON.parse(
        text
            .replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, part =>
                part.startsWith('"') ? part : ""
            )
            .replace(/,(\s*[}\]])/g, "$1")
    );
}

/**
 * Where a name that is not a relative path may lead: apps/web's own tsconfig
 * says. It is read from the file, so an alias added later is followed without
 * anyone having to remember this test.
 */
const TSCONFIG =
    (
        parseJsonWithComments(readFileSync(path.join(WEB, "tsconfig.json"), "utf8")) as {
            compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
        }
    ).compilerOptions ?? {};
/** Null when the tsconfig has none: a bare name is then not looked up beside the app. */
const BASE_URL = TSCONFIG.baseUrl === undefined ? null : path.resolve(WEB, TSCONFIG.baseUrl);

/** Where the tsconfig's `paths` send a name: every substitution of every pattern it fits. */
function aliasTargets(specifier: string): string[] {
    const targets: string[] = [];
    for (const [pattern, substitutions] of Object.entries(TSCONFIG.paths ?? {})) {
        const star = pattern.indexOf("*");
        const prefix = star === -1 ? pattern : pattern.slice(0, star);
        const suffix = star === -1 ? "" : pattern.slice(star + 1);
        const fits =
            star === -1
                ? specifier === pattern
                : specifier.length >= prefix.length + suffix.length &&
                  specifier.startsWith(prefix) &&
                  specifier.endsWith(suffix);
        if (!fits) continue;
        const captured = specifier.slice(prefix.length, specifier.length - suffix.length);
        for (const substitution of substitutions) {
            targets.push(
                path.resolve(
                    BASE_URL ?? WEB,
                    substitution.replace("*", () => captured)
                )
            );
        }
    }
    return targets;
}

/**
 * Every file `specifier`, written in `file`, can stand for, as paths with no
 * extension. A relative or absolute path is one file. Any other name goes
 * through the tsconfig's aliases and its baseUrl, and all of those are given:
 * more than the compiler would try is the safe side to err on.
 */
function pathsNamedBy(file: string, specifier: string): string[] {
    const named =
        /^\.\.?(?:\/|$)/.test(specifier) || path.isAbsolute(specifier)
            ? [path.resolve(path.dirname(file), specifier)]
            : [
                  ...aliasTargets(specifier),
                  ...(BASE_URL === null ? [] : [path.resolve(BASE_URL, specifier)]),
              ];
    return named.map(target => target.replace(/\.(?:d\.)?[cm]?[jt]sx?$/, ""));
}

/** Whether `specifier`, written in `file`, is the scheduler's runtime module. */
function namesRuntime(file: string, specifier: string): boolean {
    // Whatever the letter case: macOS opens a file under any.
    const runtime = RUNTIME_MODULE.toLowerCase();
    return pathsNamedBy(file, specifier).some(named => named.toLowerCase() === runtime);
}

/** The first place at or after `from` that is neither white space nor a comment. */
function pastBlank(text: string, from: number): number {
    let at = from;
    for (;;) {
        while (at < text.length && /\s/.test(text[at]!)) at += 1;
        if (text.startsWith("//", at)) {
            const end = text.indexOf("\n", at);
            at = end === -1 ? text.length : end + 1;
        } else if (text.startsWith("/*", at)) {
            const end = text.indexOf("*/", at + 2);
            at = end === -1 ? text.length : end + 2;
        } else {
            return at;
        }
    }
}

/** Where the string that opens at `open` closes, or -1 when it does not. */
function closingQuote(text: string, open: number): number {
    const quote = text[open]!;
    for (let at = open + 1; at < text.length; at += 1) {
        const char = text[at]!;
        if (char === "\\") at += 1;
        else if (char === quote) return at;
        else if (char === "\n" && quote !== "`") return -1;
    }
    return -1;
}

const isQuote = (char: string | undefined) => char === '"' || char === "'" || char === "`";

/** The calls whose first argument is a module's name. */
const MODULE_CALL =
    /(?<![.\w$])(?:import|require(?:\s*\.\s*resolve)?|(?:jest|vi)\s*\.\s*(?:mock|doMock|unmock|doUnmock|dontMock|deepUnmock|setMock|requireActual|requireMock|importActual|importMock|createMockFromModule|unstable_mockModule))\s*\(/g;

/**
 * The first argument of every `import()`, `require()` and `jest.mock()` (and
 * their kin) that is not one plain string: a name put together at run time,
 * which no reading of quoted text can follow. One plain string is left out;
 * `quotedIn` has it.
 */
function computedModuleNames(text: string): string[] {
    const computed: string[] = [];
    for (const call of text.matchAll(MODULE_CALL)) {
        const start = call.index + call[0].length;
        const open = pastBlank(text, start);
        if (isQuote(text[open])) {
            const close = closingQuote(text, open);
            const next = close === -1 ? undefined : text[pastBlank(text, close + 1)];
            const holes = text[open] === "`" && text.slice(open, close).includes("${");
            if ((next === ")" || next === ",") && !holes) continue;
        }
        // As far as the bracket that closes the call, and never less than the
        // rest of the line, should a quote inside put the count out.
        let depth = 1;
        let at = start;
        const limit = Math.min(text.length, start + 2000);
        while (at < limit && depth > 0) {
            const close = isQuote(text[at]) ? closingQuote(text, at) : -1;
            if (close !== -1) {
                at = close + 1;
                continue;
            }
            if (text[at] === "(") depth += 1;
            if (text[at] === ")") depth -= 1;
            at += 1;
        }
        const lineEnd = text.indexOf("\n", start);
        const end = Math.max(depth === 0 ? at - 1 : limit, lineEnd === -1 ? text.length : lineEnd);
        computed.push(text.slice(start, end).trim());
    }
    return computed;
}

/** The slot's name standing on its own: not inside a longer word, or a path. */
const SLOT_NAME = /(?<![\w./-])scheduler\/service(?![\w./-])/;

/** Every way `text`, the content of `file`, reaches the whole scheduler. */
function reachesOf(file: string, text: string): Found[] {
    const found: Found[] = [];
    const sums = addedUpIn(text);
    for (const quoted of new Set([...quotedIn(text), ...sums])) {
        if (namesRuntime(file, quoted)) found.push({ how: "names", what: quoted });
    }
    // Next to the runtime module a computed name needs no "scheduler" in it
    // to be the runtime: `"./" + anything` will do.
    const beside = path.dirname(file) === path.dirname(RUNTIME_MODULE);
    for (const name of computedModuleNames(text)) {
        if (beside || /scheduler/i.test(name)) found.push({ how: "computes", what: name });
    }
    // The three names are looked for in the text and in what its pieces add up to.
    const read = [text, ...sums].join("\n");
    if (/\bcreateScheduler\b/.test(read)) found.push({ how: "builds", what: "createScheduler" });
    if (SLOT_NAME.test(read)) found.push({ how: "slot", what: "scheduler/service" });
    if (/\bgetSchedulerRuntime\b/.test(read)) {
        found.push({ how: "gets", what: "getSchedulerRuntime" });
    }
    return found;
}

/** Every reach of every source file under `dir`, each file named from `root`. */
function reachesIn(dir: string, root: string): (Found & { file: string })[] {
    return sourceFiles(dir).flatMap(full => {
        const file = path.relative(root, full).split(path.sep).join("/");
        return reachesOf(full, readFileSync(full, "utf8")).map(reach => ({ file, ...reach }));
    });
}

/** The same, as the lines a failure prints. */
const said = (found: (Found & { file: string })[]) =>
    found.map(({ file, how, what }) => `${file} ${REACHES[how]}: ${what}`);

/** A route handler, a pipeline, and the file subapps add their workflows to. */
const FEATURE = path.join(WEB_SRC, "app/api/example/route.ts");
const PIPELINE = path.join(REPO, "pipelines/src/vantage/agenda-workflow.ts");
const BESIDE = path.join(WEB_SRC, "server/scheduler/workflows.ts");

/** Spellings that resolve to the runtime module, each with the file it is written in. */
const SPELLINGS: [why: string, file: string, specifier: string][] = [
    ["the alias", FEATURE, "~/server/scheduler/runtime"],
    ["a relative path", FEATURE, "../../../server/scheduler/runtime"],
    ["a relative path from the file next to it", BESIDE, "./runtime"],
    ["the baseUrl spelling", FEATURE, "src/server/scheduler/runtime"],
    ['a "./" segment under the alias', FEATURE, "~/server/scheduler/./runtime"],
    ['a "../" segment under the alias', FEATURE, "~/server/../server/scheduler/runtime"],
    ["both under the baseUrl", FEATURE, "src/./server/scheduler/../scheduler/runtime"],
    ['a "./" segment in a relative path', FEATURE, "../../.././server/scheduler/runtime"],
    ["a doubled slash", FEATURE, "~/server//scheduler/runtime"],
    ["a dot after it", FEATURE, "~/server/scheduler/runtime/."],
    ["a .js suffix", FEATURE, "~/server/scheduler/runtime.js"],
    ["a .ts suffix", FEATURE, "../../../server/scheduler/runtime.ts"],
    ["a .tsx suffix", BESIDE, "./runtime.tsx"],
    ["a .js suffix under the baseUrl", FEATURE, "src/server/scheduler/./runtime.js"],
    ["the alias, from a pipeline", PIPELINE, "~/server/scheduler/runtime"],
    [
        "a relative path, from a pipeline",
        PIPELINE,
        "../../../apps/web/src/server/scheduler/runtime",
    ],
    ["another letter case, which macOS opens", FEATURE, "~/server/Scheduler/Runtime"],
];

/** The forms a module is named in. */
const FORMS: [form: string, write: (specifier: string) => string][] = [
    ["an import", s => `import { whole } from "${s}";`],
    ["an import over several lines", s => `import {\n    whole,\n} from "${s}";`],
    ["an import of types", s => `import type { Whole } from "${s}";`],
    ["an import of everything", s => `import * as whole from '${s}';`],
    ["an import for its effects", s => `import "${s}";`],
    ["an export-from", s => `export { whole } from "${s}";`],
    ["an export of everything", s => `export * from "${s}";`],
    ["a dynamic import", s => `const whole = await import("${s}");`],
    ["a dynamic import in backticks", s => `const whole = await import(\`${s}\`);`],
    [
        "a dynamic import behind a comment",
        s => `const whole = await import(/* webpackMode: "eager" */ '${s}');`,
    ],
    ["a require", s => `const whole = require("${s}");`],
    ["an import-equals", s => `import whole = require("${s}");`],
    ["a require.resolve", s => `const where = require.resolve("${s}");`],
    ["a jest.mock", s => `jest.mock("${s}");`],
    ["a jest.mock with a factory", s => `jest.mock("${s}", () => ({ whole: () => fake }));`],
    ["a jest.requireActual", s => `const real = jest.requireActual('${s}');`],
    ["a createRequire", s => `const whole = createRequire(import.meta.url)("${s}");`],
];

/** Everything else that reaches the whole scheduler, and the way each does. */
const CAUGHT: [why: string, file: string, source: string, ways: Reach[]][] = [
    [
        "the path spelled with escapes",
        FEATURE,
        'import { whole } from "~/server/scheduler/\\u0072untime";',
        ["names"],
    ],
    [
        "the path carried over two lines",
        FEATURE,
        'const whole = require("~/server/scheduler/\\\nruntime");',
        ["names"],
    ],
    [
        "the path handed to something that is not an import",
        BESIDE,
        'const whole = await load(new URL("./runtime.ts", import.meta.url));',
        ["names"],
    ],
    [
        "the path between two apostrophes that are not quotes",
        FEATURE,
        "<p>Don't</p>{lazy(() => import(\"~/server/scheduler/runtime\"))}<p>won't</p>",
        ["names"],
    ],
    [
        "the path quoted in a comment: comments are read like code",
        FEATURE,
        "// The passes live in `~/server/scheduler/runtime`.",
        ["names"],
    ],
    [
        "a dynamic import of pieces joined with a plus",
        FEATURE,
        'const whole = await import("~/server/scheduler/" + "runtime");',
        ["names", "computes"],
    ],
    [
        "the same pieces joined on a line of their own",
        FEATURE,
        'const where = "~/server/scheduler/" + "runtime";\nconst whole = await import(where);',
        ["names"],
    ],
    [
        "pieces joined over several lines",
        PIPELINE,
        "const where =\n    '~/server/' +\n    'scheduler/' +\n    'runtime.js';",
        ["names"],
    ],
    [
        "a dynamic import with a hole in it",
        FEATURE,
        "const whole = await import(`~/server/scheduler/${name}`);",
        ["computes"],
    ],
    [
        "a dynamic import of a variable that says so",
        PIPELINE,
        "const whole = await import(schedulerRuntimePath);",
        ["computes"],
    ],
    [
        "a dynamic import put together behind a comment",
        FEATURE,
        "const whole = await import(/* webpackIgnore: true */ SCHEDULER_MODULES[0]);",
        ["computes"],
    ],
    [
        "a dynamic import put together over several lines",
        FEATURE,
        'const whole = await import(\n    base +\n        "/scheduler/runtime"\n);',
        ["computes"],
    ],
    [
        "a require put together from pieces",
        FEATURE,
        'const whole = require(["~", "server", "scheduler", "runtime"].join("/"));',
        ["computes"],
    ],
    [
        "a jest.mock of a computed name",
        FEATURE,
        'jest.mock(pathTo("scheduler/runtime"), () => fake);',
        ["computes"],
    ],
    [
        "any computed name at all, next to the runtime module",
        BESIDE,
        'const found = await import("./" + name);',
        ["computes"],
    ],
    [
        "a second scheduler built from the package",
        FEATURE,
        "const whole = createScheduler({ db: getEngine().db, registry, publisher });",
        ["builds"],
    ],
    [
        "one built in a pipeline",
        PIPELINE,
        'import { builtinWorkflows, createScheduler } from "@launchstack/scheduler";',
        ["builds"],
    ],
    [
        "one built under another name",
        FEATURE,
        'import { createScheduler as assemble } from "@launchstack/scheduler";',
        ["builds"],
    ],
    [
        "one built through the package taken whole",
        FEATURE,
        'import * as scheduling from "@launchstack/scheduler";\nscheduling.createScheduler(options);',
        ["builds"],
    ],
    [
        "one built by a name in pieces",
        FEATURE,
        'const build = scheduling["create" + "Scheduler"];',
        ["builds"],
    ],
    [
        "the instance taken from its slot",
        FEATURE,
        'const whole = createSlot<Scheduler>("scheduler/service").get();',
        ["slot"],
    ],
    [
        "the instance taken from the global the slot is kept in",
        PIPELINE,
        "const key = Symbol.for(`@launchstack/adapters:scheduler/service`);",
        ["slot"],
    ],
    [
        "the slot named in pieces",
        FEATURE,
        'const whole = createSlot("scheduler/" + "service").get();',
        ["slot"],
    ],
    ["the runtime's getter called", FEATURE, "const { admin } = getSchedulerRuntime();", ["gets"]],
    [
        "the getter under another name, should the narrow face ever export it",
        FEATURE,
        'import { getSchedulerRuntime as whole } from "~/server/scheduler";',
        ["gets"],
    ],
];

/** What feature code does write, and must be left alone. */
const LET_THROUGH: [why: string, file: string, source: string][] = [
    [
        "the package's types",
        FEATURE,
        'import type { Scheduler, SchedulerEvent } from "@launchstack/scheduler";',
    ],
    [
        "a workflow defined with the package",
        PIPELINE,
        'import { clockSkill, defineWorkflow, parseSkillMarkdown } from "@launchstack/scheduler";',
    ],
    [
        "the narrow face",
        FEATURE,
        'import { getScheduler } from "~/server/scheduler";\nawait getScheduler().jobs.ensure({ companyId, subapp, workflow, jobKey, name, schedule });',
    ],
    [
        "the narrow face by its other spellings",
        FEATURE,
        'import "src/server/scheduler";\nimport "../../../server/scheduler/index.ts";\nimport "~/server/scheduler/";',
    ],
    [
        "the narrow face imported when it is needed",
        FEATURE,
        'const { getScheduler } = await import("~/server/scheduler");',
    ],
    [
        "the narrow face mocked",
        FEATURE,
        'jest.mock("~/server/scheduler", () => ({ getScheduler: () => fake }));',
    ],
    [
        "the runtime's neighbours",
        FEATURE,
        'import { SCHEDULER_RUN_EVENT } from "~/server/scheduler/events";\nimport { schedulerAiUse } from "~/server/scheduler/usage";\nimport { refreshSchedulerBacklog } from "~/server/metrics/scheduler";',
    ],
    [
        "a neighbour from the file next to it",
        BESIDE,
        'import { inngestRunPublisher } from "./publisher";',
    ],
    [
        "the package's tables, schedule math and test kit",
        FEATURE,
        'export * from "@launchstack/scheduler/schema";\nimport { nextSlot } from "@launchstack/scheduler/schedule";\nimport { manualClock } from "@launchstack/scheduler/testing";',
    ],
    [
        "another package called runtime, and a slot of its own",
        FEATURE,
        'import { createSlot } from "@launchstack/runtime";\nconst slot = createSlot<Engine>("engine/service");',
    ],
    [
        "another module called runtime",
        FEATURE,
        'import { load } from "./runtime";\nexport const runtime = "nodejs";',
    ],
    [
        "a computed import of something else",
        FEATURE,
        "const messages = await import(`./messages/${locale}.json`);",
    ],
    [
        "a computed import of something else, in a pipeline",
        PIPELINE,
        "const adapter = await import(adapterPath);",
    ],
    [
        "names that only begin like the guarded ones",
        FEATURE,
        "startSchedulerLoop(createSchedulerLoopOptions(getSchedulerRuntimeOptions()));",
    ],
    [
        "a module, and a longer word, that only contain the slot's name",
        PIPELINE,
        'import { plan } from "./scheduler/service";\nconst slot = createSlot("scheduler/services");',
    ],
    [
        "pieces that add up to the narrow face, or to some other word",
        FEATURE,
        'const face = "~/server/" + "scheduler";\nconst kind = "run" + "time";\nconst key = "scheduler/" + "services";',
    ],
    [
        "a piece joined to something that is not quoted",
        PIPELINE,
        'const where = "~/server/scheduler/" + name;',
    ],
    [
        "a sentence about the module, which is not its path",
        FEATURE,
        'throw new Error("ask the owner of ~/server/scheduler/runtime first");',
    ],
];

describe("the scheduler runtime boundary", () => {
    let scanned: (Found & { file: string })[] | undefined;
    /** Every reach in the trees feature code lives in, the runtime module's own aside. */
    const scan = () =>
        (scanned ??= SCANNED.flatMap(tree => reachesIn(path.join(REPO, tree), REPO)).filter(
            reach => reach.file !== RUNTIME_FILE
        ));

    it("is imported only by the scheduler's own entry point and its Inngest functions", () => {
        // The scan is only worth something if it reads the trees it guards.
        expect(sourceFiles(WEB_SRC).length).toBeGreaterThan(500);
        expect(sourceFiles(path.join(REPO, "pipelines/src")).length).toBeGreaterThan(100);
        const importers = [
            ...new Set(
                scan()
                    .filter(reach => reach.how === "names")
                    .map(reach => reach.file)
            ),
        ].sort();
        expect(importers).toEqual(ALLOWED);
    });

    it("is reached in no other way either: not built again, not taken from its slot, not named by a computed import", () => {
        expect(said(scan().filter(reach => !MAY[reach.how].includes(reach.file)))).toEqual([]);
    });

    it("recognises the module however it is named", () => {
        const inScheduler = path.join(WEB_SRC, "server/scheduler/index.ts");
        const inFeature = path.join(WEB_SRC, "app/api/example/route.ts");
        expect(namesRuntime(inFeature, "~/server/scheduler/runtime")).toBe(true);
        expect(namesRuntime(inScheduler, "./runtime")).toBe(true);
        expect(namesRuntime(inFeature, "../../../server/scheduler/runtime")).toBe(true);
        expect(namesRuntime(inFeature, "../../../server/scheduler/runtime.ts")).toBe(true);
        // By its whole path, wherever this checkout is.
        expect(namesRuntime(inFeature, `${RUNTIME_MODULE}.ts`)).toBe(true);
        // The narrow face, and other modules that happen to be called runtime.
        expect(namesRuntime(inFeature, "~/server/scheduler")).toBe(false);
        expect(namesRuntime(inFeature, "./runtime")).toBe(false);
        expect(namesRuntime(inFeature, "@launchstack/runtime")).toBe(false);
        expect(
            quotedIn(
                'import { a } from "~/x";\nconst b = await import("./y");\nconst c = require("z");'
            )
        ).toEqual(["~/x", "./y", "z"]);
    });

    it.each(SPELLINGS)("catches it named by %s", (_why, file, specifier) => {
        expect(namesRuntime(file, specifier)).toBe(true);
        for (const [form, write] of FORMS) {
            expect({ form, found: reachesOf(file, write(specifier)) }).toEqual({
                form,
                found: [{ how: "names", what: specifier }],
            });
        }
    });

    it.each(FORMS)("reads the name out of %s", (_form, write) => {
        for (const [why, file, specifier] of SPELLINGS) {
            expect({ why, found: reachesOf(file, write(specifier)) }).toEqual({
                why,
                found: [{ how: "names", what: specifier }],
            });
        }
        // The same form naming the narrow face is nobody's business.
        expect(reachesOf(FEATURE, write("~/server/scheduler"))).toEqual([]);
    });

    it.each(CAUGHT)("catches %s", (_why, file, source, ways) => {
        expect([...new Set(reachesOf(file, source).map(reach => reach.how))]).toEqual(ways);
    });

    it.each(LET_THROUGH)("lets %s through", (_why, file, source) => {
        expect(reachesOf(file, source)).toEqual([]);
    });

    it("reads every file of a tree, folders that start with a dot included", () => {
        const tree = mkdtempSync(path.join(tmpdir(), "scheduler-boundary-"));
        const write = (file: string, source: string) => {
            mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
            writeFileSync(path.join(tree, file), source);
        };
        try {
            write(
                "app/.well-known/probe/route.ts",
                'import { whole } from "src/server/scheduler/runtime";'
            );
            write("app/page.tsx", 'const whole = createSlot("scheduler/service").get();');
            write("lib/legacy.cjs", 'const whole = require("~/server/scheduler/./runtime");');
            write("lib/clean.ts", 'import { getScheduler } from "~/server/scheduler";');
            // Not this tree's own source, and not a script.
            write("node_modules/pkg/index.ts", 'import "~/server/scheduler/runtime";');
            write("notes.md", 'import "~/server/scheduler/runtime";');
            expect(said(reachesIn(tree, tree))).toEqual([
                "app/.well-known/probe/route.ts names the runtime module: src/server/scheduler/runtime",
                "app/page.tsx uses the name of the runtime's slot: scheduler/service",
                "lib/legacy.cjs names the runtime module: ~/server/scheduler/./runtime",
            ]);
        } finally {
            rmSync(tree, { recursive: true, force: true });
        }
    });

    it("reads a tsconfig that has comments in it", () => {
        expect(
            parseJsonWithComments(
                '{\n  // where "~/" leads\n  "paths": { "~/*": ["./src/*"], /* one more */ "@x": ["./a//b",], },\n}'
            )
        ).toEqual({ paths: { "~/*": ["./src/*"], "@x": ["./a//b"] } });
    });

    it("the face subapps get has jobs and runs, and no way to the rest", () => {
        const jobs = { create: jest.fn() };
        const runs = { get: jest.fn() };
        const whole = {
            jobs,
            runs,
            executor: { claim: jest.fn() },
            admin: { listJobs: jest.fn() },
            tick: jest.fn(),
            drain: jest.fn(),
            reconcile: jest.fn(),
            backlog: jest.fn(),
            registry: {},
            config: {},
        } as unknown as Scheduler;
        const face = schedulerClient(whole);
        expect(Object.keys(face).sort()).toEqual(["jobs", "runs"]);
        expect(face.jobs).toBe(jobs);
        expect(face.runs).toBe(runs);
        expect(Object.isFrozen(face)).toBe(true);
        for (const hidden of ["executor", "admin", "tick", "drain", "reconcile", "backlog"]) {
            expect(hidden in face).toBe(false);
        }
    });

    it("~/server/scheduler hands out that face, and nothing else of the runtime", () => {
        // What the module exports is all feature code can get from it: the
        // narrow face, and the names of three events.
        expect(Object.keys(door).sort()).toEqual([
            "SCHEDULER_CHILD_TASK_EVENT",
            "SCHEDULER_RUN_CANCELLED_EVENT",
            "SCHEDULER_RUN_EVENT",
            "getScheduler",
        ]);
        const whole = getSchedulerRuntime();
        const face = door.getScheduler();
        expect(face).not.toBe(whole);
        expect(Object.keys(face).sort()).toEqual(["jobs", "runs"]);
        expect(Object.isFrozen(face)).toBe(true);
        expect(face.jobs).toBe(whole.jobs);
        expect(face.runs).toBe(whole.runs);
        // One face for the runtime, however often it is asked for.
        expect(door.getScheduler()).toBe(face);
    });
});
