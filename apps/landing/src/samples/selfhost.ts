/*
 * Self-hosting sample: a terminal beside the list of what runs. Install with
 * one command, answer three questions, check it, keep it running.
 * Steps match the Self-hosting journey: 0 install · 1 setup · 2 doctor · 3 operate.
 *
 * The terminal prints what deploy/install.sh and the launchstack CLI print on
 * main, with lines left out and the setup answers condensed; the frame says the
 * output is illustrative. Like commands, the CLI's output is in English in both
 * languages, so it stays here. Every other word comes from
 * src/messages/<locale>/samples/selfhost.json through opts.t.
 */
import { LSIcon } from "./icons";
import { D, R, type Sample, type StepOptions } from "./runtime";

const h = R.h;

D.css(
    "selfhost",
    [
        /* If a host gives the window less height than it needs, each column scrolls inside it (the whole body on a phone) */
        ".dt-main{flex:1;min-width:0;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:10px;padding:12px}",
        ".dt-main>*{flex-shrink:0}",
        /* Terminal, on the code surface in both themes */
        ".dt-term{--dt-soft:color-mix(in oklab,var(--code-ink) 80%,var(--code-bg));--dt-ok:color-mix(in oklab,var(--ok) 60%,var(--code-ink));flex:1;min-width:0;display:flex;flex-direction:column;border:1px solid var(--code-line);background:var(--code-bg);color:var(--code-ink)}",
        ".d-root .dt-term{border-radius:var(--r-md)}",
        ".dt-termbar{display:flex;align-items:center;gap:8px;min-height:30px;padding:4px 6px 4px 10px;border-bottom:1px solid var(--code-line);border-radius:var(--r-md) var(--r-md) 0 0;background:var(--code-bg-2)}",
        ".dt-lights{display:inline-flex;gap:4px}",
        ".dt-lights i{width:8px;height:8px;border-radius:50%;background:var(--code-line)}",
        ".dt-title{font-family:var(--font-mono);font-size:11px;color:var(--code-ink-muted)}",
        ".dt-copy{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:var(--r-xs);border:1px solid var(--code-line);background:var(--code-bg);color:var(--dt-soft);font-size:11px}",
        ".dt-copy:hover{color:var(--code-ink)}",
        ".dt-copy[hidden]{display:none}",
        /* Tall enough for the longest output (doctor) at every width, so the window keeps one height from step to step */
        ".dt-screen{flex:1;min-height:287px;padding:9px 12px 10px;font-family:var(--font-mono);font-variant-ligatures:none;font-size:11.5px;line-height:1.55;color:var(--dt-soft);overflow-wrap:anywhere}",
        ".dt-line{min-height:1.55em;white-space:pre-wrap}",
        ".dt-ps{color:var(--code-ink-muted);user-select:none;-webkit-user-select:none}",
        ".dt-cmd{color:var(--code-ink);font-weight:500}",
        ".dt-hi{color:var(--code-accent);font-weight:500}",
        ".dt-good{color:var(--dt-ok);font-weight:500}",
        ".dt-strong{color:var(--code-ink);font-weight:500}",
        ".dt-gap{min-height:.7em}",
        /* Day-to-day commands */
        ".dt-ops{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:1px solid var(--line);background:var(--panel)}",
        ".d-root .dt-ops{border-radius:var(--r-md)}",
        ".dt-chips{display:flex;flex-wrap:wrap;gap:5px}",
        ".dt-chip{padding:3px 9px;border-radius:var(--r-full);border:1px solid var(--line);background:var(--panel);color:var(--ink);font-family:var(--font-mono);font-variant-ligatures:none;font-size:11px;white-space:nowrap;transition:background .15s var(--ease),border-color .15s var(--ease)}",
        ".dt-chip span{color:var(--ink-3)}",
        ".dt-chip:hover{border-color:var(--ink-4)}",
        ".dt-chip[aria-pressed=true]{border-color:var(--accent);background:var(--accent-soft);color:var(--accent-ink)}",
        ".dt-chip[aria-pressed=true] span{color:inherit;opacity:.75}",
        ".dt-desc{min-height:18px;font-size:12px;color:var(--ink-2)}",
        /* What runs */
        ".dt-runs{width:236px;flex-shrink:0;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:7px;padding:12px;border-left:1px solid var(--line);background:var(--bg-2)}",
        ".dt-runs>*{flex-shrink:0}",
        ".dt-list{display:flex;flex-direction:column}",
        ".dt-svc{display:flex;align-items:flex-start;gap:8px;padding:2px 0;min-width:0;font-size:12.5px;line-height:1.35;color:var(--ink-2)}",
        ".dt-svc>span:last-child{min-width:0}",
        ".dt-svc .d-dot{margin-top:5px;transition:background .3s var(--ease)}",
        ".dt-svc--opt .d-dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--ink-4)}",
        ".dt-req{margin-top:auto;padding-top:8px;border-top:1px solid var(--line);font-size:11.5px;color:var(--ink-3)}",
        /* Narrow column: say "launchstack" once so the six commands stay in a few rows */
        "@container demo (max-width:700px){.dt-chips::before{content:'launchstack';align-self:center;font-family:var(--font-mono);font-size:11px;color:var(--ink-3)}.dt-chip{position:relative}.dt-chip span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}}",
        "@container demo (max-width:560px){.dt-body{overflow:auto}.dt-main,.dt-runs{flex:none;overflow:visible}.dt-runs{width:auto;border-left:0;border-top:1px solid var(--line)}.dt-list--req{display:grid;grid-template-columns:1fr 1fr;column-gap:12px}}",
    ].join("")
);

type Kind = "cmd" | "out" | "ans" | "ok" | "step" | "end" | "svc" | "gap";
/** A terminal line: its kind, its text and, for "out", a highlighted tail. */
type Line = readonly [Kind, string?, string?];
type Script = "install" | "setup" | "doctor";
type OpId = "status" | "logs" | "update" | "backup" | "restore" | "config";
interface Op {
    id: OpId;
    /** What the chip shows after "launchstack". */
    args: string;
    /** The command as typed. */
    run: string;
    out: Line[];
}

const INSTALL =
    "curl -fsSL https://raw.githubusercontent.com/Deodat-Lawson/LaunchStack/main/deploy/install.sh | bash";
const HOME = "/home/acme/.launchstack";
const ADDRESS = "launchstack.acme.example";
const BACKUP = HOME + "/backups/launchstack-20261124-020000.tar.gz";

/** What runs (catalogue: runs.services.<id>) and each one's container, as the guide lists them. */
const SERVICES: readonly (readonly [string, string])[] = [
    ["app", "app"],
    ["worker", "worker"],
    ["db", "db"],
    ["storage", "seaweedfs"],
    ["converter", "document-converter"],
    ["editing", "adeu-docs-editing"],
    ["pdf", "gotenberg"],
    ["jobs", "inngest"],
    ["redis", "inngest-redis"],
    ["https", "caddy"],
];
/** The optional services: a product's name stays here, a description is in the catalogue (runs.extras.<id>). */
const OPTIONAL: readonly { id: string; name?: string }[] = [
    { id: "docling", name: "Docling" },
    { id: "transcription" },
    { id: "searxng", name: "SearXNG" },
];

/*
 * With no release that carries a bundle, the installer installs the main
 * branch ("edge", the latest images); that is what it prints on main today.
 */
const SCRIPTS: Record<Script, Line[]> = {
    install: [
        ["cmd", INSTALL],
        ["out", "No release with a self-host bundle was found; installing the main branch (edge)."],
        ["out", "Fetching the main branch of Deodat-Lawson/LaunchStack..."],
        ["gap"],
        ["out", "LaunchStack edge is installed in " + HOME],
        ["out", "Next, answer a few questions and start it:"],
        ["gap"],
        ["out", "  ", "launchstack setup"],
    ],
    setup: [
        ["cmd", "launchstack setup"],
        ["out", "How will people reach LaunchStack?"],
        ["ans", "A domain I own: " + ADDRESS],
        ["out", "Which model provider answers chat?"],
        ["ans", "An OpenAI-compatible endpoint, key ••••••••••••"],
        ["out", "Which provider embeds documents so they become searchable?"],
        ["ans", "OpenAI, key ••••••••••••"],
        // Then a yes or no for each optional extra; the summary before writing says what was chosen.
        ["out", "  Extras       OCR: no   Whisper: no   Web search: no"],
        ["ok", "Wrote " + HOME + "/.env (secrets: 13 generated, 0 kept)."],
        ["step", "Starting LaunchStack"],
        ["end", "LaunchStack is running at https://" + ADDRESS],
    ],
    doctor: [
        ["cmd", "launchstack doctor"],
        ["step", "Configuration and live checks"],
        ["ok", "Preflight passed."],
        ["step", "Containers"],
        ...SERVICES.map((s): Line => ["svc", s[1]]),
        ["ok", "Every container is healthy."],
    ],
};
/* The commands are the guide's day-to-day commands; each one's description is in the catalogue (ops.<id>). */
const OPS: Op[] = [
    {
        id: "status",
        args: "status",
        run: "launchstack status",
        out: [["out", "URL       https://" + ADDRESS], ["gap"], ["svc", "app"], ["svc", "worker"]],
    },
    {
        id: "logs",
        args: "logs [service]",
        run: "launchstack logs worker",
        out: [
            [
                "out",
                'worker-1  | {"level":"info","time":"2026-11-24T09:00:12.418Z","msg":"worker http listening (healthz/readyz/metrics/api/inngest)","port":8020}',
            ],
        ],
    },
    {
        id: "update",
        args: "update [version]",
        run: "launchstack update",
        out: [
            ["step", "Backing up before the update"],
            ["ok", "Updated to latest."],
        ],
    },
    {
        id: "backup",
        args: "backup [file]",
        run: "launchstack backup",
        out: [
            ["ok", "Backup written to " + BACKUP + " (212M)."],
            ["out", "It contains every secret of this install; keep it private."],
        ],
    },
    {
        id: "restore",
        args: "restore <file>",
        run: "launchstack restore ~/.launchstack/backups/launchstack-20261124-020000.tar.gz",
        out: [
            ["step", "Restoring every database"],
            ["ok", "Restored from " + BACKUP + "."],
        ],
    },
    {
        id: "config",
        args: "config show",
        run: "launchstack config show",
        out: [
            ["out", "# " + HOME + "/.env (secrets redacted)"],
            ["out", "CHAT_API_KEY=[redacted, 20 chars]"],
        ],
    },
];
/** Commands left on screen in the operate step. */
const KEEP = 3;
const PARTS = ["install", "setup", "doctor", "operate"];

function op(id: OpId | null): Op | undefined {
    return OPS.find(o => o.id === id);
}

function line(spec: Line, fade: boolean): HTMLElement {
    const [kind, text = "", tail] = spec;
    const el = h("div.dt-line" + (fade ? ".d-fade" : ""));
    if (kind === "gap") el.className = "dt-line dt-gap";
    else if (kind === "cmd") {
        el.appendChild(h("span.dt-ps", { text: "$ " }));
        el.appendChild(h("span.dt-cmd", { text: text }));
    } else if (kind === "ans") {
        el.appendChild(h("span.dt-ps", { text: "  › " }));
        el.appendChild(h("span.dt-hi", { text: text }));
    } else if (kind === "ok") {
        el.appendChild(h("span.dt-good", { text: " ok  " }));
        el.appendChild(document.createTextNode(text));
    } else if (kind === "svc") {
        // One container and its health, as `launchstack doctor` and `status` print it.
        el.appendChild(document.createTextNode("  " + text.padEnd(22) + " "));
        el.appendChild(h("span.dt-good", { text: "healthy" }));
    } else if (kind === "step") {
        el.appendChild(h("span.dt-hi", { text: "==> " }));
        el.appendChild(h("span.dt-strong", { text: text }));
    } else if (kind === "end") el.appendChild(h("span.dt-strong", { text: text }));
    else {
        el.appendChild(document.createTextNode(text));
        if (tail) el.appendChild(h("span.dt-hi", { text: tail }));
    }
    return el;
}

const sample: Sample = {
    steps: 4,
    mount: function (root, opts) {
        const t = opts.t;
        const st: {
            step: number;
            mode: Script | "ops";
            shown: number;
            hist: OpId[];
            sel: OpId | null;
            up: boolean;
        } = {
            step: 1,
            mode: "setup",
            shown: SCRIPTS.setup.length,
            hist: [],
            sel: null,
            up: true,
        };
        const tl = D.timeline();
        const frame = D.frame(root, { icon: "server", title: t("app.title"), tag: t("app.tag") });

        const copy = h("button.dt-copy", {
            type: "button",
            "aria-label": t("terminal.copyLabel"),
            html: LSIcon("copy", 12) + "<span>" + R.esc(t("terminal.copy")) + "</span>",
            onclick: function () {
                // The site can do this one for real: the command is the guide's.
                const done = function (): void {
                    R.toast(t("terminal.copied"));
                };
                const failed = function (): void {
                    R.toast(t("terminal.copyFailed"));
                };
                if (typeof navigator.clipboard?.writeText !== "function") return failed();
                navigator.clipboard.writeText(INSTALL).then(done, failed);
            },
        });
        const screen = h("div.dt-screen", { role: "log", "aria-label": t("terminal.label") });
        const term = h("div.dt-term", { "data-part": "install setup doctor" }, [
            h("div.dt-termbar", null, [
                h("span.dt-lights", { "aria-hidden": "true" }, [h("i"), h("i"), h("i")]),
                h("span.dt-title", { text: "acme@server: ~" }),
                h("span.d-grow"),
                copy,
            ]),
            screen,
        ]);
        const desc = h("p.dt-desc", { "aria-live": "polite" });
        const chips = OPS.map(function (o) {
            return h(
                "button.dt-chip",
                {
                    type: "button",
                    "aria-pressed": "false",
                    onclick: function () {
                        choose(o.id);
                    },
                },
                [h("span", { text: "launchstack " }), o.args]
            );
        });
        const ops = h("div.dt-ops", { "data-part": "operate" }, [
            h("span.d-label", { text: t("ops.label") }),
            h("div.dt-chips", { role: "group", "aria-label": t("ops.label") }, chips),
            desc,
        ]);
        const state = h("span.d-muted.d-small", { "aria-live": "polite" });
        const dots: HTMLElement[] = [];
        const runs = h("aside.dt-runs", { "aria-label": t("runs.label") }, [
            h("div.d-row", null, [
                h("span.d-label", { text: t("runs.label") }),
                h("span.d-grow"),
                state,
            ]),
            h(
                "div.dt-list.dt-list--req",
                null,
                SERVICES.map(function (s) {
                    const dot = h("span.d-dot");
                    dots.push(dot);
                    return h("div.dt-svc", null, [
                        dot,
                        h("span", { text: t("runs.services." + s[0]) }),
                    ]);
                })
            ),
            h("span.d-label", { text: t("runs.optional") }),
            h(
                "div.dt-list",
                null,
                OPTIONAL.map(function (o) {
                    return h("div.dt-svc.dt-svc--opt", null, [
                        h("span.d-dot"),
                        h("span", null, [
                            o.name ?? t("runs.extras." + o.id + ".name"),
                            h("span.d-muted.d-small", {
                                text: " · " + t("runs.extras." + o.id + ".note"),
                            }),
                        ]),
                    ]);
                })
            ),
            h("p.dt-req", { text: t("runs.requirements") }),
        ]);
        frame.body.classList.add("dt-body");
        frame.body.appendChild(h("div.dt-main", null, [term, ops]));
        frame.body.appendChild(runs);

        function paintRuns(): void {
            dots.forEach(function (dot) {
                dot.classList.toggle("d-dot--ok", st.up);
            });
            state.textContent = st.up
                ? t("runs.running", { count: SERVICES.length })
                : t("runs.notStarted");
        }
        /** Draw the terminal; the last `fadeLast` lines fade in. */
        function paintTerm(fadeLast: number): void {
            let lines: Line[] = [];
            if (st.mode === "ops")
                st.hist.forEach(function (id, i) {
                    const o = op(id);
                    if (!o) return;
                    if (i) lines.push(["gap"]);
                    lines.push(["cmd", o.run]);
                    lines = lines.concat(o.out);
                });
            else lines = SCRIPTS[st.mode].slice(0, st.shown);
            screen.textContent = "";
            lines.forEach(function (spec, i) {
                screen.appendChild(line(spec, fadeLast > 0 && i >= lines.length - fadeLast));
            });
            copy.hidden = st.mode !== "install";
        }
        function paintOps(): void {
            chips.forEach(function (chip, i) {
                chip.setAttribute("aria-pressed", OPS[i]?.id === st.sel ? "true" : "false");
            });
            desc.textContent = st.sel ? t("ops." + st.sel) : t("ops.hint");
        }
        function choose(id: OpId): void {
            tl.cancel();
            if (st.mode !== "ops") st.hist = [];
            st.mode = "ops";
            st.sel = id;
            st.up = true;
            st.hist = st.hist.concat([id]).slice(-KEEP);
            paintRuns();
            // The command and what it printed fade in.
            paintTerm((op(id)?.out.length ?? 0) + 1);
            paintOps();
            D.focus(root, PARTS[st.step]);
        }

        function setStep(i: number, o?: StepOptions): void {
            const instant = !!o?.instant || opts.reduced;
            tl.cancel();
            st.step = i;
            st.sel = null;
            if (i === 3) {
                st.mode = "ops";
                st.sel = "update";
                st.hist = ["update"];
                st.up = true;
            } else {
                const mode: Script = i === 0 ? "install" : i === 1 ? "setup" : "doctor";
                const script = SCRIPTS[mode];
                st.mode = mode;
                st.shown = script.length;
                st.up = i > 0;
                if (i === 1 && !instant) {
                    // The answers arrive one line at a time, once; the services turn on with the last line.
                    st.shown = 1;
                    st.up = false;
                    for (let n = 2; n <= script.length; n++)
                        tl.at((n - 1) * 160, function () {
                            st.shown = n;
                            if (n === script.length) {
                                st.up = true;
                                paintRuns();
                            }
                            paintTerm(1);
                        });
                }
            }
            paintRuns();
            paintTerm(0);
            paintOps();
            D.focus(root, PARTS[i]);
        }

        paintRuns();
        paintTerm(0);
        paintOps();
        D.focus(root, PARTS[st.step]);
        return {
            setStep: setStep,
            destroy: function () {
                tl.cancel();
            },
        };
    },
};

export default sample;
