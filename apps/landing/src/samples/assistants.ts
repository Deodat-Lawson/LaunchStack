/*
 * Assistants sample: copy the server URL, add it to an assistant, sign in and
 * pick the workspace, then watch the assistant search and read.
 * Steps match the Assistants journey: 0 url · 1 client · 2 signin · 3 tools.
 *
 * Words come from src/messages/<locale>/samples/assistants.json through opts.t.
 * Assistant names, commands, the server URL, workspace, file and tool names
 * stay here.
 *
 * What an assistant may do follows the scopes it asked for and the person's
 * role in the workspace they pick (apps/web/src/server/mcp/connect-request.ts):
 * the consent screen lists only what that role allows, and tools/list leaves
 * out the tools it doesn't. So the sample's second workspace is one where the
 * person is a Viewer.
 */
import { LSIcon } from "./icons";
import { D, R, type Kid, type Sample, type StepOptions } from "./runtime";

const h = R.h;

D.css(
    "assistants",
    [
        /* If a host gives the window less height than a screen needs, the screen scrolls inside it */
        ".da-main{flex:1;min-width:0;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:10px;padding:12px 14px}",
        ".da-main>*{flex-shrink:0}",
        ".da-box{display:flex;flex-direction:column;border:1px solid var(--line);background:var(--panel);min-width:0}",
        ".d-root .da-box{border-radius:var(--r-md)}",
        /* Settings › Account › Assistants (MCP) */
        ".da-desc{font-size:12px;color:var(--ink-3)}",
        ".da-url{gap:5px;padding:10px 12px}",
        ".da-urlrow{display:flex;gap:6px;align-items:stretch;min-width:0}",
        ".da-urlval{flex:1;min-width:0;display:flex;align-items:center;padding:5px 10px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--bg-2);font-family:var(--font-mono);font-variant-ligatures:none;font-size:12px;color:var(--ink);overflow-wrap:anywhere}",
        ".da-connect{gap:8px;padding:10px 12px}",
        ".da-tabs{display:flex;flex-wrap:wrap;gap:2px;align-self:flex-start;max-width:100%;padding:2px;border-radius:var(--r-md);background:var(--bg-sunk);border:1px solid var(--line-2)}",
        ".da-tabs button{padding:3px 10px;border-radius:var(--r-sm);font-size:12px;color:var(--ink-2);white-space:nowrap}",
        ".da-tabs button[aria-pressed=true]{background:var(--panel);color:var(--ink);box-shadow:var(--shadow-1),inset 0 0 0 1px var(--line)}",
        ".da-panel{display:flex;flex-direction:column;gap:7px;min-height:104px}",
        ".da-step{display:flex;gap:8px;align-items:flex-start;color:var(--ink-2)}",
        ".da-step b{color:var(--ink);font-weight:600}",
        ".da-n{width:18px;height:18px;margin-top:1px;border-radius:50%;background:var(--accent-soft);color:var(--accent-ink);font-size:10.5px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}",
        ".da-code{display:flex;align-items:flex-start;gap:8px;padding:6px 7px 6px 10px;border:1px solid var(--code-line);border-radius:var(--r-sm);background:var(--code-bg);color:var(--code-ink);min-width:0}",
        ".da-code code{flex:1;min-width:0;padding-top:1px;font-family:var(--font-mono);font-variant-ligatures:none;font-size:11.5px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere}",
        ".da-copy{display:inline-flex;align-items:center;justify-content:center;width:24px;height:22px;border-radius:var(--r-xs);border:1px solid var(--code-line);background:var(--code-bg-2);color:var(--code-ink-muted);flex-shrink:0}",
        ".da-copy:hover{color:var(--code-ink)}",
        ".da-inline{font-family:var(--font-mono);font-variant-ligatures:none;font-size:11.5px;padding:1px 4px;border-radius:var(--r-xs);background:var(--bg-sunk);color:var(--ink)}",
        /* Sign in, pick the workspace, allow access */
        ".da-center{flex:1 0 auto;display:flex;align-items:center;justify-content:center;min-width:0}",
        ".da-signin{width:min(640px,100%);gap:11px;padding:14px 16px}",
        ".da-tile{width:28px;height:28px;border-radius:var(--r-sm);background:var(--accent-soft);color:var(--accent-ink);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}",
        ".da-cols{display:grid;grid-template-columns:1fr 1.4fr;gap:14px}",
        ".da-fs{border:0;padding:0;margin:0;min-width:0;display:flex;flex-direction:column;gap:4px}",
        ".da-fs legend{padding:0;margin-bottom:5px}",
        ".da-opt{display:flex;align-items:center;gap:8px;padding:6px 9px;border:1px solid var(--line);border-radius:var(--r-sm);cursor:pointer;min-width:0;line-height:1.35}",
        ".da-opt.is-on{border-color:var(--accent);background:var(--accent-soft)}",
        ".da-opt input{accent-color:var(--accent);margin:0;flex-shrink:0}",
        ".da-grant{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:var(--r-sm);background:var(--bg-2);color:var(--ink-2);min-height:92px}",
        ".da-lines{display:flex;flex-direction:column;gap:5px}",
        ".da-lines li{display:flex;gap:7px;align-items:flex-start;color:var(--ink);font-size:12px;line-height:1.4}",
        ".da-lines svg{color:var(--ok-ink);margin-top:1px}",
        ".da-foot{display:flex;flex-wrap:wrap;align-items:center;gap:8px}",
        /* The assistant, connected */
        ".da-chat{flex:1 0 auto;gap:9px;padding:11px 12px}",
        ".da-chathead{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;min-width:0}",
        ".da-thread{display:flex;flex-direction:column;gap:7px}",
        ".da-wait{visibility:hidden}",
        ".da-q{align-self:flex-end;max-width:88%;padding:6px 11px;border-radius:var(--r-md) var(--r-md) var(--r-xs) var(--r-md);background:var(--accent-soft);color:var(--ink)}",
        ".da-tool{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;padding:5px 9px;border:1px solid var(--line-2);border-radius:var(--r-sm);background:var(--bg-2);font-size:12px;color:var(--ink-2);min-width:0}",
        ".da-tool>span:first-child{display:inline-flex;color:var(--ink-3)}",
        ".da-tname{font-family:var(--font-mono);font-size:11.5px;font-weight:500;color:var(--ink)}",
        ".da-hits{display:flex;flex-wrap:wrap;gap:4px;flex-basis:100%;padding-left:21px}",
        ".da-a{line-height:1.5;color:var(--ink-2)}",
        ".da-a b{color:var(--ink);font-weight:600}",
        ".da-tools{display:flex;flex-wrap:wrap;align-items:center;gap:4px 5px;margin-top:auto;padding-top:9px;border-top:1px solid var(--line-2)}",
        ".da-tools .d-label{margin-right:4px}",
        ".da-tools .d-chip{font-family:var(--font-mono);font-size:11px}",
        ".da-tools .d-chip.is-off{opacity:.5;border-style:dashed}",
        ".da-access{flex-basis:100%;padding-top:2px}",
        "@container demo (max-width:640px){.da-cols{grid-template-columns:1fr}.da-grant{min-height:0}}",
        /* Below 560px the steps differ in height, so the window holds one height per range */
        "@container demo (max-width:560px){.da-win{--d-h:580px}.da-main{padding:12px}.da-hits{padding-left:0}}",
        "@container demo (max-width:440px){.da-win{--d-h:640px}.da-acting{display:none}.da-tools{gap:3px 4px}.da-tools .d-chip{padding:1px 6px;font-size:10.5px}}",
        "@container demo (max-width:380px){.da-win{--d-h:745px}}",
    ].join("")
);

const SERVER_URL = "https://your-instance.example/api/mcp";
const EMAIL = "you@example.com";
const DOC_A = "Onboarding interviews, October.docx";
const DOC_B = "Support tickets, Q3 summary.pdf";

type ClientId = "claude" | "chatgpt" | "claude-code" | "codex" | "gemini-cli";
type CopyWhat = "serverUrl" | "command" | "signInCommand";
/** A sentence from the catalogue; `bold` names its parts that are menu labels (catalogue keys). */
interface Line {
    key: string;
    bold?: Record<string, string>;
}
interface Client {
    id: ClientId;
    name: string;
    steps?: Line[];
    code?: { text: string; copy: CopyWhat }[];
    /** A note under the commands; `code` names its parts that are commands, as they are typed. */
    note?: { key: string; code?: Record<string, string> };
}
interface Workspace {
    id: string;
    name: string;
    role: "owner" | "viewer";
    /** The role can add documents, so the assistant may save and add (documents.upload). */
    write: boolean;
}

/* The product's own setup instructions (Settings › Account › Assistants (MCP)). */
const CLAUDE: Client = {
    id: "claude",
    name: "Claude",
    steps: [
        { key: "clients.claude.step1", bold: { menu: "clients.claude.step1Menu" } },
        {
            key: "clients.claude.step2",
            bold: {
                signIn: "clients.claude.step2SignIn",
                identity: "clients.claude.step2Identity",
                register: "clients.claude.step2Register",
            },
        },
        { key: "clients.signInPick" },
    ],
};
const CLIENTS: Client[] = [
    CLAUDE,
    {
        id: "chatgpt",
        name: "ChatGPT",
        steps: [
            {
                key: "clients.chatgpt.step1",
                bold: { menu: "clients.chatgpt.step1Menu", mode: "clients.chatgpt.step1Mode" },
            },
            { key: "clients.chatgpt.step2" },
            { key: "clients.signInPick" },
        ],
    },
    {
        id: "claude-code",
        name: "Claude Code",
        code: [
            { text: "claude mcp add --transport http launchstack " + SERVER_URL, copy: "command" },
        ],
        note: { key: "clients.claudeCode.note", code: { code: "/mcp" } },
    },
    {
        id: "codex",
        name: "Codex CLI",
        code: [
            { text: "codex mcp add launchstack --url " + SERVER_URL, copy: "command" },
            { text: "codex mcp login launchstack", copy: "signInCommand" },
        ],
        note: { key: "clients.codex.note" },
    },
    {
        id: "gemini-cli",
        name: "Gemini CLI",
        code: [
            { text: "gemini mcp add --transport http launchstack " + SERVER_URL, copy: "command" },
        ],
        note: { key: "clients.geminiCli.note", code: { code: "/mcp auth launchstack" } },
    },
];
const ACME: Workspace = { id: "acme", name: "Acme", role: "owner", write: true };
const WORKSPACES: Workspace[] = [
    ACME,
    { id: "labs", name: "Acme Labs", role: "viewer", write: false },
];
/*
 * The tools, in the order the server lists them (apps/web/src/server/mcp/tools/index.ts).
 * `write` ones need the write scope and a role that can add or edit documents.
 * list_prospects is left out, and so is a count: on main it answers only when
 * the workspace has Beta apps on, while Prospects is on for everyone.
 */
const TOOLS: { name: string; write?: boolean }[] = [
    { name: "search" },
    { name: "fetch" },
    { name: "list_sources" },
    { name: "find_similar_companies" },
    { name: "save_conversation", write: true },
    { name: "add_document", write: true },
    { name: "start_upload", write: true },
    { name: "list_diagrams" },
    { name: "read_diagram" },
    { name: "create_diagram", write: true },
    { name: "edit_diagram", write: true },
];
const PARTS = ["url", "client", "signin", "tools"];
let mounts = 0;

const sample: Sample = {
    steps: 4,
    mount: function (root, opts) {
        const t = opts.t;
        const st: { step: number; client: Client; ws: Workspace } = {
            step: 1,
            client: CLAUDE,
            ws: ACME,
        };
        const uid = "da" + String(++mounts);
        const tl = D.timeline();
        const frame = D.frame(root, { icon: "plug", title: t("app.title") });
        const main = h("div.da-main");
        frame.win.classList.add("da-win");
        frame.body.appendChild(main);
        /** A catalogue sentence with some of its parts drawn as elements (a menu label in bold, a command as code). */
        function rich(
            key: string,
            parts: Record<string, Node>,
            values?: Record<string, string>
        ): Kid[] {
            const names = Object.keys(parts);
            const all: Record<string, string> = { ...values };
            names.forEach((n, i) => {
                all[n] = "\u0001" + String(i) + "\u0002";
            });
            return t(key, all)
                .split(/\u0001(\d+)\u0002/)
                .map((piece, j) => {
                    if (j % 2 === 0) return piece;
                    const name = names[Number(piece)];
                    return name ? (parts[name] ?? null) : null;
                });
        }
        function bold(keys: Record<string, string> | undefined): Record<string, Node> {
            const out: Record<string, Node> = {};
            for (const [name, key] of Object.entries(keys ?? {}))
                out[name] = h("b", { text: t(key) });
            return out;
        }
        function code(texts: Record<string, string> | undefined): Record<string, Node> {
            const out: Record<string, Node> = {};
            for (const [name, text] of Object.entries(texts ?? {}))
                out[name] = h("code.da-inline", { text });
            return out;
        }
        function copyButton(cls: string, what: CopyWhat, withText: boolean): HTMLElement {
            const label = t("settings.copyLabel", { label: t("settings.copyLabels." + what) });
            return h("button." + cls, {
                type: "button",
                "aria-label": label,
                title: label,
                html:
                    LSIcon("copy", 13) +
                    (withText ? "<span>" + R.esc(t("settings.copy")) + "</span>" : ""),
                onclick: function () {
                    R.toast(t("settings.copyNote", { what }));
                },
            });
        }

        /* ── Steps 0 and 1: the settings section ──────────────────────── */
        function settingsScreen(): HTMLElement[] {
            const panel = h("div.da-panel", { "aria-live": "polite" });
            const tabs = CLIENTS.map(function (c) {
                return h("button", {
                    type: "button",
                    text: c.name,
                    onclick: function () {
                        st.client = c;
                        sync();
                    },
                });
            });
            function sync(): void {
                const c = st.client;
                tabs.forEach((tab, i) => {
                    tab.setAttribute("aria-pressed", CLIENTS[i] === c ? "true" : "false");
                });
                panel.textContent = "";
                (c.steps ?? []).forEach(function (line, i) {
                    panel.appendChild(
                        h("div.da-step", null, [
                            h("span.da-n", { text: String(i + 1) }),
                            h("p", null, rich(line.key, bold(line.bold))),
                        ])
                    );
                });
                (c.code ?? []).forEach(function (line) {
                    panel.appendChild(
                        h("div.da-code", null, [
                            h("code", { text: line.text }),
                            copyButton("da-copy", line.copy, false),
                        ])
                    );
                });
                if (c.note)
                    panel.appendChild(h("p.da-step", null, rich(c.note.key, code(c.note.code))));
            }
            sync();
            return [
                h("p.da-desc", { text: t("settings.description") }),
                h("div.da-box.da-url", { "data-part": "url" }, [
                    h("span.d-label", { text: t("settings.serverUrl") }),
                    h("div.da-urlrow", null, [
                        h("code.da-urlval", { text: SERVER_URL }),
                        copyButton("d-btn", "serverUrl", true),
                    ]),
                    h("p.d-muted.d-small", { text: t("settings.pasteIt") }),
                ]),
                h("div.da-box.da-connect", { "data-part": "client" }, [
                    h("span.d-h", { text: t("settings.connectTitle") }),
                    h(
                        "div.da-tabs",
                        { role: "group", "aria-label": t("settings.assistantTabs") },
                        tabs
                    ),
                    panel,
                ]),
            ];
        }

        /* ── Step 2: sign in, pick the workspace, allow access ────────── */
        function signinScreen(): HTMLElement[] {
            const acts = h("p");
            const lines = h("ul.da-lines");
            const options = WORKSPACES.map(function (w) {
                const input = h("input", {
                    type: "radio",
                    name: uid + "-ws",
                    value: w.id,
                    checked: w === st.ws,
                    onchange: function () {
                        st.ws = w;
                        sync();
                    },
                });
                return {
                    w,
                    el: h("label.da-opt", null, [
                        input,
                        h("b.d-trunc", { text: w.name }),
                        h("span.d-grow"),
                        h("span.d-muted.d-small", { text: t("signin.roles." + w.role) }),
                    ]),
                };
            });
            /** What the consent screen lists: only what the person's role in that workspace allows. */
            function sync(): void {
                const w = st.ws;
                options.forEach(o => o.el.classList.toggle("is-on", o.w === w));
                acts.textContent = t("signin.actsAs", {
                    assistant: st.client.name,
                    email: EMAIL,
                    workspace: w.name,
                });
                lines.textContent = "";
                for (const scope of w.write ? ["read", "write", "addDocuments"] : ["read"])
                    lines.appendChild(
                        h("li", { html: LSIcon("check", 13) }, [
                            h("span", { text: t("signin.scopes." + scope, { workspace: w.name }) }),
                        ])
                    );
            }
            sync();
            return [
                h("div.da-center", null, [
                    h("div.da-box.da-signin", { "data-part": "signin" }, [
                        h("div.d-row", { style: "align-items:flex-start" }, [
                            h("span.da-tile", { html: LSIcon("plug", 15) }),
                            h("div.d-col", null, [
                                h("span.d-h", { text: t("clients.signInPick") }),
                                h("span.d-muted.d-small", { text: t("signin.sub") }),
                            ]),
                        ]),
                        h("div.da-cols", null, [
                            h(
                                "fieldset.da-fs",
                                null,
                                [h("legend.d-label", { text: t("signin.workspace") })].concat(
                                    options.map(o => o.el)
                                )
                            ),
                            h("div.da-fs", { role: "group", "aria-label": t("signin.access") }, [
                                h("span.d-label", {
                                    text: t("signin.access"),
                                    style: "margin-bottom:5px",
                                }),
                                h("div.da-grant", { "aria-live": "polite" }, [acts, lines]),
                            ]),
                        ]),
                        h("div.da-foot", null, [
                            h("button.d-btn.d-btn--primary", {
                                type: "button",
                                text: t("signin.allow"),
                                onclick: function () {
                                    R.toast(t("signin.allowNote"));
                                },
                            }),
                            h("button.d-btn", {
                                type: "button",
                                text: t("signin.deny"),
                                onclick: function () {
                                    R.toast(t("signin.denyNote"));
                                },
                            }),
                            h("span.d-muted.d-small", { text: t("signin.limits") }),
                        ]),
                    ]),
                ]),
            ];
        }

        /* ── Step 3: the assistant works from the workspace ───────────── */
        function docChip(name: string): HTMLElement {
            return h("span.d-chip", { title: name, html: LSIcon("file-text", 11) }, [
                h("span.d-trunc", { text: name }),
            ]);
        }
        function chatScreen(animate: boolean): HTMLElement[] {
            const w = st.ws;
            const rows = [
                h("p.da-q", { text: t("chat.question") }),
                h("div.da-tool", null, [
                    h("span", { html: LSIcon("search", 13) }),
                    h("span.da-tname", { text: "search" }),
                    h("span.d-trunc", { text: t("chat.query") }),
                    h("span.d-grow"),
                    h("span.d-badge", { text: t("chat.documents", { count: 2 }) }),
                    h("div.da-hits", null, [docChip(DOC_A), docChip(DOC_B)]),
                ]),
                h("div.da-tool", null, [
                    h("span", { html: LSIcon("file-search", 13) }),
                    h("span.da-tname", { text: "fetch" }),
                    h("span.d-trunc", { text: DOC_A }),
                    h("span.d-grow"),
                    h("span.d-badge", { text: t("chat.fullText") }),
                ]),
                h(
                    "p.da-a",
                    null,
                    rich("chat.answer", {
                        docA: h("b", { text: DOC_A }),
                        docB: h("b", { text: DOC_B }),
                    })
                ),
            ];
            function reveal(n: number, fade: boolean): void {
                rows.forEach(function (r, i) {
                    const wasWaiting = r.classList.contains("da-wait");
                    r.classList.toggle("da-wait", i >= n);
                    if (fade && wasWaiting && i < n) r.classList.add("d-fade");
                });
            }
            if (animate) {
                // The rows arrive one after another, once, then nothing runs.
                reveal(1, false);
                tl.at(400, function () {
                    reveal(2, true);
                })
                    .at(900, function () {
                        reveal(3, true);
                    })
                    .at(1450, function () {
                        reveal(4, true);
                    });
            }
            return [
                h("div.da-box.da-chat", { "data-part": "tools" }, [
                    h("div.da-chathead", null, [
                        h("span.da-tile", { html: LSIcon("bot", 15) }),
                        // Not named after a real assistant: the exchange below is sample data.
                        h("b", { text: t("chat.assistant") }),
                        h("span.d-chip", { html: LSIcon("plug", 11) + "<span>launchstack</span>" }),
                        h("span.d-badge" + (w.write ? ".d-badge--ok" : ""), {
                            text: t(w.write ? "chat.badge.write" : "chat.badge.read"),
                        }),
                        h("span.d-grow"),
                        h("span.d-muted.d-small.da-acting", {
                            text: t("chat.acting", { workspace: w.name }),
                        }),
                    ]),
                    h("div.da-thread", { "aria-live": "polite" }, rows),
                    h(
                        "div.da-tools",
                        null,
                        [h("span.d-label", { text: t("chat.tools") })]
                            .concat(
                                TOOLS.map(function (tool) {
                                    const off = !!tool.write && !w.write;
                                    return h("span.d-chip" + (off ? ".is-off" : ""), {
                                        text: tool.name,
                                        title: off
                                            ? t("chat.toolOff", { workspace: w.name })
                                            : null,
                                    });
                                })
                            )
                            .concat([
                                h("p.d-muted.d-small.da-access", {
                                    text: t("chat.access", { level: w.write ? "write" : "read" }),
                                }),
                            ])
                    ),
                ]),
            ];
        }

        function paint(animate: boolean): void {
            const kids =
                st.step < 2
                    ? settingsScreen()
                    : st.step === 2
                      ? signinScreen()
                      : chatScreen(animate);
            main.textContent = "";
            kids.forEach(k => main.appendChild(k));
            D.focus(root, PARTS[st.step]);
        }
        function setStep(i: number, o?: StepOptions): void {
            tl.cancel();
            const sameScreen = st.step < 2 && i < 2;
            st.step = i;
            // Moving between the two settings steps only moves the ring.
            if (sameScreen && main.firstChild) {
                D.focus(root, PARTS[i]);
                return;
            }
            paint(!o?.instant && !opts.reduced);
        }

        paint(false);
        return {
            setStep: setStep,
            destroy: function () {
                tl.cancel();
            },
        };
    },
};

export default sample;
