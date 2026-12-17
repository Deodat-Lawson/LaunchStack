/*
 * Chat sample: tick sources, ask in plain language, read what the answer did,
 * open a citation at its passage, then keep or share the chat.
 * Steps match the Chat journey: 0 sources · 1 composer · 2 trace · 3 citation · 4 actions.
 *
 * As in the app, the ticked sources are searched first and the answer cites
 * what it used. When they hold nothing for the question, or none is ticked,
 * the model looks through the workspace's sources itself (the app's source
 * tools), so the answer is still grounded.
 *
 * Words come from src/messages/<locale>/samples/chat.json through opts.t.
 * File names stay here; anything in a language (folder names, questions,
 * answers, excerpts) is in the catalogue.
 */
import { LSIcon } from "./icons";
import { D, R, type Sample, type StepOptions } from "./runtime";

const h = R.h;
const esc = R.esc;
let seq = 0;

D.css(
    "chat",
    [
        ".dc-side{display:flex;flex-direction:column;gap:8px;padding:10px}",
        ".dc-side .d-seg{display:flex}",
        ".dc-side .d-seg button{flex:1;text-align:center}",
        ".dc-search{position:relative}",
        ".dc-search>svg{position:absolute;left:8px;top:8px;color:var(--ink-4);pointer-events:none}",
        ".dc-search .d-input{padding-left:28px}",
        ".dc-railhead{padding:2px 6px 0}",
        ".dc-link{font-size:11.5px;color:var(--ink-3);padding:0 2px;border-radius:var(--r-xs)}",
        ".dc-link:hover{color:var(--accent-ink)}",
        ".dc-list{display:flex;flex-direction:column;gap:1px;padding:3px}",
        ".dc-src{display:flex;align-items:flex-start;gap:8px;width:100%;padding:5px 6px;border-radius:var(--r-sm);cursor:pointer;min-width:0}",
        ".dc-src:hover{background:var(--panel)}",
        ".dc-src[aria-current=true]{background:var(--panel);box-shadow:inset 0 0 0 1px var(--line)}",
        ".dc-src .d-check{margin-top:2px}",
        ".dc-ico{display:inline-flex;flex-shrink:0;color:var(--ink-3)}",
        ".dc-src>.dc-ico{margin-top:2px}",
        ".dc-two{display:flex;flex-direction:column;flex:1;min-width:0;line-height:1.3}",
        ".dc-none{padding:6px}",
        ".dc-main{flex:1;min-width:0;display:flex;flex-direction:column}",
        ".dc-head{display:flex;align-items:center;gap:8px;padding:7px 12px;border-bottom:1px solid var(--line)}",
        ".dc-thread{flex:1;min-width:0;min-height:308px;display:flex;flex-direction:column;gap:9px;padding:12px 14px}",
        ".dc-top{display:flex;align-items:flex-start;gap:12px;min-width:0}",
        ".dc-lead{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px}",
        ".dc-empty{flex:1}",
        ".dc-emptyico{display:inline-flex;padding:8px;border-radius:var(--r-md);background:var(--accent-soft);color:var(--accent-ink)}",
        ".dc-user{align-self:flex-end;max-width:88%;padding:6px 11px;border-radius:var(--r-md) var(--r-md) var(--r-xs) var(--r-md);background:var(--accent-soft);color:var(--ink);overflow-wrap:anywhere}",
        ".dc-trace{border:1px solid var(--line);background:var(--bg-2)}",
        ".dc-tracehead{display:flex;align-items:center;gap:6px;width:100%;padding:5px 9px;font-size:12px;color:var(--ink-2)}",
        ".dc-tracehead:hover{color:var(--ink)}",
        ".dc-tracehead .dc-ico{color:var(--accent)}",
        ".dc-tracebody{display:flex;flex-direction:column;gap:5px;padding:3px 9px 9px}",
        ".dc-step{display:flex;align-items:flex-start;gap:7px;font-size:12px;color:var(--ink-2)}",
        ".dc-step>.dc-ico{margin-top:1px}",
        ".dc-step.is-on{color:var(--ink)}",
        ".dc-step.is-on>.dc-ico{color:var(--accent)}",
        ".dc-detail{display:block;font-size:11.5px;color:var(--ink-3)}",
        ".dc-title{font-size:14px;font-weight:600;line-height:1.3;color:var(--ink);letter-spacing:var(--ls-tight)}",
        ".dc-titlerow{display:flex;flex-wrap:wrap;align-items:center;gap:8px}",
        ".dc-text{color:var(--ink-2);line-height:1.55;overflow-wrap:anywhere}",
        ".dc-cit{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;margin:0 1px;border-radius:var(--r-full);background:var(--accent-soft);color:var(--accent-ink);font-size:10px;font-weight:700;line-height:1;vertical-align:1px}",
        ".dc-cit:hover,.dc-cit[aria-pressed=true]{background:var(--accent);color:var(--accent-fg)}",
        ".dc-ground{display:flex;flex-wrap:wrap;align-items:center;gap:5px;font-size:12px;color:var(--ink-2)}",
        ".dc-ground>.dc-ico{color:var(--ok)}",
        ".dc-ground>b{font-weight:600;color:var(--ink);margin-right:2px}",
        ".dc-chipbtn{cursor:pointer}",
        ".dc-chipbtn:hover{border-color:var(--ink-4)}",
        ".dc-chipbtn[aria-pressed=true]{background:var(--accent-soft);color:var(--accent-ink);border-color:transparent}",
        ".dc-chipbtn>b{font-weight:700;color:var(--accent-ink)}",
        ".dc-actions{display:flex;flex-wrap:wrap;gap:6px;position:relative;z-index:1}",
        ".dc-pop{position:absolute;left:0;top:calc(100% + 8px);z-index:4;max-width:100%;display:flex;align-items:flex-start;gap:8px;padding:8px 11px;background:var(--panel);border:1px solid var(--line);border-radius:var(--r-md);box-shadow:var(--shadow-3)}",
        ".dc-pop .dc-ico{color:var(--ok);margin-top:2px}",
        ".dc-citewrap{width:244px;flex-shrink:0}",
        ".dc-citewrap:empty{display:none}",
        ".dc-cite{display:flex;flex-direction:column;gap:7px;padding:10px;border:1px solid var(--line);background:var(--bg-2)}",
        ".dc-x{display:inline-flex;padding:3px;border-radius:var(--r-xs);color:var(--ink-3)}",
        ".dc-x:hover{background:var(--panel-2);color:var(--ink)}",
        ".dc-open{white-space:normal;text-align:left;justify-content:space-between}",
        ".dc-note{display:flex;gap:8px;align-items:flex-start;color:var(--ink-2)}",
        ".dc-composer{padding:0 12px 12px}",
        ".dc-box{display:flex;flex-direction:column;border:1px solid var(--line);background:var(--bg-2)}",
        ".dc-chips{display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:8px 8px 0;min-height:30px}",
        ".dc-chipx{display:inline-flex;margin-right:-3px;border-radius:50%;color:var(--ink-4)}",
        ".dc-chipx:hover{color:var(--ink)}",
        ".dc-inrow{display:flex;gap:6px;padding:7px 8px}",
        ".dc-inrow .d-input{flex:1;min-width:0}",
        ".dc-send{padding:5px 10px}",
        ".dc-starters{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:7px 8px;border-top:1px solid var(--line-2)}",
        ".dc-starter{cursor:pointer;white-space:normal;text-align:left;color:var(--ink)}",
        ".dc-starter:hover{border-color:var(--accent);color:var(--accent-ink)}",
        ".dc-shuffle{padding:3px 8px}",
        "@container demo (max-width:760px){.dc-thread{min-height:392px}.dc-top{flex-direction:column;align-items:stretch}.dc-citewrap{width:auto}.dc-thread.dc-cited>.dc-actions{display:none}}",
        "@container demo (max-width:560px){.dc-thread{min-height:412px}.dc-src .dc-two{flex-direction:row;align-items:baseline;gap:8px}.dc-src .dc-two>:first-child{flex-shrink:0;max-width:70%}.dc-src .dc-two>:last-child{margin-left:auto}}",
    ].join("")
);

/** A source in the rail: a file keeps its name here; a folder's name is in the catalogue (sources.<id>.name). */
interface Source {
    id: string;
    file?: string;
    icon: string;
}
const SOURCES: Source[] = [
    { id: "customers", icon: "mic" },
    { id: "strategy", icon: "file-text" },
    { id: "engineering", icon: "file-text" },
    { id: "pricing", file: "Pricing notes.md", icon: "file-text" },
    { id: "funnel", file: "Onboarding funnel.xlsx", icon: "file-spreadsheet" },
];

/*
 * Each part of an answer rests on one source (`s`, with `n` passages found).
 * Its words are in the catalogue under qa.<id>.<part>: `text` is how it reads
 * when every cited source is ticked, `alone` (when there is one) how it reads
 * when some are not; the excerpt is `before`, `cited` and `after` (the ones
 * marked here).
 */
interface Part {
    s: number;
    n: number;
    alone?: boolean;
    before?: boolean;
    after?: boolean;
}
interface QA {
    id: string;
    parts: Part[];
}
const QAS: QA[] = [
    {
        id: "focus",
        parts: [
            { s: 0, n: 2, before: true },
            { s: 1, n: 2, alone: true, before: true },
            { s: 2, n: 2, alone: true, before: true },
        ],
    },
    {
        id: "asking",
        parts: [
            { s: 0, n: 3, before: true },
            { s: 4, n: 1, alone: true, before: true, after: true },
            { s: 3, n: 1, alone: true, before: true },
        ],
    },
    {
        id: "launch",
        parts: [
            { s: 1, n: 2, before: true },
            { s: 2, n: 2, before: true },
            { s: 4, n: 1, alone: true, before: true, after: true },
        ],
    },
];
const PART_KEYS = ["p1", "p2", "p3"];

/** The History tab: three chats and one tool run (a Proposals funder search). */
interface HistoryItem {
    qi?: number;
    title?: string;
    meta: string;
    icon: string;
    go?: string;
}
const HISTORY: HistoryItem[] = [
    { qi: 0, meta: "history.today", icon: "message-square" },
    { qi: 1, meta: "history.yesterday", icon: "message-square" },
    { qi: 2, meta: "history.monday", icon: "message-square" },
    {
        title: "history.funderSearch",
        meta: "history.funderSearchMeta",
        icon: "pen-line",
        go: "proposals",
    },
];

const PARTS = ["sources", "composer", "trace", "citation", "actions"];
/** The answer is drawn: no trace step is still running. */
const DONE = 99;

function ico(name: string, size?: number): HTMLElement {
    return h("span.dc-ico", { html: LSIcon(name, size ?? 13) });
}
function norm(text: string): string {
    return text
        .toLowerCase()
        .replace(/[?!.？！。\s]+$/, "")
        .trim();
}

interface Cite {
    /** The part's index in its answer. */
    i: number;
    /** The citation's number in the text. */
    n: number;
    p: Part;
    text: string;
}
/** How an answer reads over the sources ticked right now, and the steps the trace shows for it. */
interface View {
    cites: Cite[];
    passages: number;
    /** How the answer found its passages: in the ticked sources, or by looking through the workspace (after the ticked ones held nothing). */
    how: "ticked" | "tools" | "toolsAfterNothing";
    seconds: number;
}
interface TraceStep {
    icon: string;
    /** While it runs, and once it is done. */
    active: string;
    done: string;
    detail?: string;
}

const sample: Sample = {
    steps: 5,
    mount: function (root, opts) {
        const t = opts.t;
        const uid = "dc" + ++seq;
        const tl = D.timeline();
        const st: {
            step: number;
            tab: "sources" | "history";
            query: string;
            on: boolean[];
            rot: number;
            ask: { qi: number; text: string } | null;
            phase: number;
            trace: boolean;
            cite: number | null;
            share: boolean;
            fresh: string;
        } = {
            step: 2,
            tab: "sources",
            query: "",
            on: SOURCES.map(() => true),
            rot: 0,
            ask: { qi: 0, text: question(0) },
            phase: DONE,
            trace: true,
            cite: null,
            share: false,
            fresh: "",
        };
        const frame = D.frame(root, { icon: "zap", title: t("app.title") });

        function question(qi: number): string {
            return t("qa." + (QAS[qi]?.id ?? "") + ".q");
        }
        function sourceName(i: number): string {
            const s = SOURCES[i];
            if (!s) return "";
            return s.file ?? t("sources." + s.id + ".name");
        }
        /** Which sample answer a typed question is about; -1 when none fits. */
        function match(text: string): number {
            const q = norm(text);
            for (let i = 0; i < QAS.length; i++) if (q === norm(question(i))) return i;
            if (/customer|asking|feedback|interview|want|客户|访谈|反馈|想要|需求/.test(q))
                return 1;
            if (/launch|ready|ship|release|发布|上线|准备好|就绪/.test(q)) return 2;
            if (/focus|next|priorit|重点|下一步|优先|专注/.test(q)) return 0;
            return -1;
        }

        /* ── Rail ── */
        const seg = h("div.d-seg", { role: "group", "aria-label": t("rail.tabs") });
        const search = h("input.d-input", {
            type: "text",
            autocomplete: "off",
            oninput: function (e: Event) {
                st.query = (e.target as HTMLInputElement).value;
                paintRail();
                D.focus(root, PARTS[st.step]);
            },
        }) as HTMLInputElement;
        const searchWrap = h("div.dc-search", { html: LSIcon("search", 13) });
        searchWrap.appendChild(search);
        const railHost = h("div.d-col", { style: "gap:4px" });
        let railToggle: HTMLElement | null = null;
        frame.body.appendChild(h("div.d-side.dc-side", null, [seg, searchWrap, railHost]));

        /* ── Main ── */
        const thread = h("div.dc-thread", { "aria-live": "polite" });
        const citeHost = h("div.dc-citewrap");
        const chips = h("div.dc-chips");
        const starters = h("div.dc-starters");
        const input = h("input.d-input", {
            type: "text",
            id: uid + "-q",
            autocomplete: "off",
            "aria-label": t("composer.label"),
            onkeydown: function (e: Event) {
                const k = e as KeyboardEvent;
                if (k.key === "Enter" && !k.isComposing) {
                    k.preventDefault();
                    send();
                }
            },
        }) as HTMLInputElement;
        const box = h("div.dc-box", { "data-part": "composer" }, [
            chips,
            h("div.dc-inrow", null, [
                input,
                h("button.d-btn.d-btn--primary.dc-send", {
                    type: "button",
                    "aria-label": t("composer.send"),
                    html: LSIcon("send", 13),
                    onclick: send,
                }),
            ]),
            starters,
        ]);
        frame.body.appendChild(
            h("div.dc-main", null, [
                h("div.dc-head", null, [
                    h("span.d-h.d-trunc", { text: t("main.title") }),
                    h("span.d-grow"),
                    h("button.d-btn", {
                        type: "button",
                        html: LSIcon("plus", 13) + "<span>" + esc(t("main.newChat")) + "</span>",
                        onclick: newChat,
                    }),
                ]),
                thread,
                h("div.dc-composer", null, [box]),
            ])
        );

        function count(): number {
            return st.on.filter(Boolean).length;
        }
        /** The answer as it reads over the sources ticked right now. */
        function view(qi: number): View {
            const qa = QAS[qi];
            const parts = qa ? qa.parts : [];
            const key = "qa." + (qa?.id ?? "") + ".";
            const live = parts.map((p, i) => ({ p, i })).filter(l => st.on[l.p.s]);
            const all = live.length === parts.length;
            // Nothing ticked covers it: the model looks through the workspace itself and finds every part.
            const used = live.length ? live : parts.map((p, i) => ({ p, i }));
            const cites = used.map((l, n) => ({
                i: l.i,
                n: n + 1,
                p: l.p,
                text: t(
                    key +
                        (PART_KEYS[l.i] ?? "") +
                        (all || !live.length || !l.p.alone ? ".text" : ".alone")
                ),
            }));
            const passages = used.reduce((sum, l) => sum + l.p.n, 0);
            if (live.length) return { cites, passages, how: "ticked", seconds: 6 };
            return {
                cites,
                passages,
                how: count() ? "toolsAfterNothing" : "tools",
                seconds: count() ? 9 : 8,
            };
        }
        function traceSteps(qi: number, v: View): TraceStep[] {
            const lookup: TraceStep = {
                icon: "search",
                active: t("trace.searchingFor", {
                    query: t("qa." + (QAS[qi]?.id ?? "") + ".query"),
                }),
                done: "",
            };
            lookup.done = lookup.active;
            const write: TraceStep = {
                icon: "pen-line",
                active: t("trace.writing"),
                done: t("trace.wrote"),
            };
            const searching = t("trace.searching", { count: count() });
            if (v.how === "ticked")
                return [
                    {
                        icon: "file-search",
                        active: searching,
                        done: t("trace.found", { passages: v.passages, sources: v.cites.length }),
                        detail: v.cites.map(c => sourceName(c.p.s)).join(t("trace.nameSeparator")),
                    },
                    write,
                ];
            if (v.how === "toolsAfterNothing")
                return [
                    { icon: "file-search", active: searching, done: t("trace.nothing") },
                    lookup,
                    write,
                ];
            return [lookup, write];
        }
        function shown(): View | null {
            return st.ask && st.ask.qi >= 0 && st.phase === DONE ? view(st.ask.qi) : null;
        }

        function syncRailToggle(): void {
            if (railToggle)
                railToggle.textContent = count() ? t("rail.clear") : t("rail.selectAll");
        }
        function paintRail(): void {
            seg.textContent = "";
            (["sources", "history"] as const).forEach(function (tab) {
                seg.appendChild(
                    h("button", {
                        type: "button",
                        "aria-pressed": st.tab === tab ? "true" : "false",
                        text: t("rail." + tab),
                        onclick: function () {
                            st.tab = tab;
                            st.query = "";
                            search.value = "";
                            paintRail();
                            D.focus(root, PARTS[st.step]);
                        },
                    })
                );
            });
            const filter = st.tab === "sources" ? t("rail.filterSources") : t("rail.filterHistory");
            search.placeholder = filter;
            search.setAttribute("aria-label", filter);
            railHost.textContent = "";
            railToggle = null;
            const q = st.query.trim().toLowerCase();
            function hit(title: string, meta: string): boolean {
                return !q || (title + " " + meta).toLowerCase().includes(q);
            }
            if (st.tab === "sources") {
                railToggle = h("button.dc-link", {
                    type: "button",
                    onclick: function () {
                        const to = !count();
                        st.on = st.on.map(() => to);
                        changed(false);
                    },
                });
                syncRailToggle();
                railHost.appendChild(
                    h("div.d-row.dc-railhead", null, [
                        h("span.d-label", { text: t("rail.workspace") }),
                        h("span.d-grow"),
                        railToggle,
                    ])
                );
                const list = h("div.dc-list", { "data-part": "sources" });
                SOURCES.forEach(function (s, i) {
                    const name = sourceName(i);
                    const meta = t("sources." + s.id + ".meta");
                    if (!hit(name, meta)) return;
                    const id = uid + "-s" + i;
                    list.appendChild(
                        h("label.dc-src", { for: id }, [
                            h("input.d-check", {
                                type: "checkbox",
                                id: id,
                                checked: !!st.on[i],
                                onchange: function (e: Event) {
                                    st.on[i] = (e.target as HTMLInputElement).checked;
                                    changed(true);
                                },
                            }),
                            ico(s.icon, 14),
                            h("span.dc-two", null, [
                                h("span.d-trunc", { text: name }),
                                h("span.d-muted.d-small.d-trunc", { text: meta }),
                            ]),
                        ])
                    );
                });
                if (!list.childNodes.length)
                    list.appendChild(h("p.d-muted.d-small.dc-none", { text: t("rail.noSources") }));
                railHost.appendChild(list);
            } else {
                railHost.appendChild(
                    h("div.d-row.dc-railhead", null, [
                        h("span.d-label", { text: t("rail.historyLabel") }),
                    ])
                );
                const hist = h("div.dc-list");
                HISTORY.forEach(function (it) {
                    const title = it.qi != null ? question(it.qi) : t(it.title ?? "");
                    const meta = t(it.meta);
                    if (!hit(title, meta)) return;
                    hist.appendChild(
                        h(
                            "button.dc-src",
                            {
                                type: "button",
                                "aria-current":
                                    st.ask && it.qi != null && st.ask.qi === it.qi ? "true" : null,
                                onclick: function () {
                                    if (it.go) {
                                        if (opts.go) opts.go(it.go);
                                        else R.toast(t("history.openNote", { title: title }));
                                        return;
                                    }
                                    if (it.qi == null) return;
                                    tl.cancel();
                                    input.value = "";
                                    st.ask = { qi: it.qi, text: question(it.qi) };
                                    st.phase = DONE;
                                    st.cite = null;
                                    st.share = false;
                                    st.trace = false;
                                    paintRail();
                                    paintMain();
                                },
                            },
                            [
                                ico(it.icon, 14),
                                h("span.dc-two", null, [
                                    h("span.d-trunc", { text: title }),
                                    h("span.d-muted.d-small.d-trunc", { text: meta }),
                                ]),
                            ]
                        )
                    );
                });
                if (!hist.childNodes.length)
                    hist.appendChild(h("p.d-muted.d-small.dc-none", { text: t("rail.noHistory") }));
                railHost.appendChild(hist);
            }
        }

        function paintChips(): void {
            chips.textContent = "";
            const n = count();
            input.placeholder = n
                ? t("composer.placeholderSources", { count: n })
                : t("composer.placeholder");
            if (!n) {
                chips.appendChild(h("span.d-muted.d-small", { text: t("composer.noSources") }));
                return;
            }
            SOURCES.forEach(function (s, i) {
                if (!st.on[i]) return;
                const name = sourceName(i);
                chips.appendChild(
                    h("span.d-chip", null, [
                        ico(s.icon, 12),
                        h("span.d-trunc", { text: name }),
                        h("button.dc-chipx", {
                            type: "button",
                            "aria-label": t("composer.remove", { title: name }),
                            html: LSIcon("x", 11),
                            onclick: function () {
                                st.on[i] = false;
                                changed(false);
                            },
                        }),
                    ])
                );
            });
        }
        function paintStarters(): void {
            starters.textContent = "";
            starters.appendChild(h("span.d-label", { text: t("composer.starters") }));
            [0, 1].forEach(function (k) {
                const q = question((st.rot + k) % QAS.length);
                starters.appendChild(
                    h("button.d-chip.dc-starter", {
                        type: "button",
                        text: q,
                        onclick: function () {
                            tl.cancel();
                            input.value = q;
                            input.focus({ preventScroll: true });
                        },
                    })
                );
            });
            starters.appendChild(h("span.d-grow"));
            starters.appendChild(
                h("button.d-btn.d-btn--ghost.dc-shuffle", {
                    type: "button",
                    html: LSIcon("shuffle", 12) + "<span>" + esc(t("composer.shuffle")) + "</span>",
                    onclick: function () {
                        st.rot = (st.rot + 1) % QAS.length;
                        paintStarters();
                    },
                })
            );
        }

        function openCite(i: number): void {
            st.cite = st.cite === i ? null : i;
            st.fresh = st.cite == null ? "" : "cite";
            paintMain();
        }
        function paintThread(): void {
            thread.textContent = "";
            const ask = st.ask;
            if (!ask) {
                const n = count();
                thread.appendChild(
                    h("div.d-empty.dc-empty", null, [
                        h("span.dc-emptyico", { html: LSIcon("zap", 18) }),
                        h("span.d-h", { text: t("empty.title") }),
                        h("span.d-small", {
                            text: n ? t("empty.selected", { count: n }) : t("empty.none"),
                        }),
                    ])
                );
                return;
            }
            const bubble = h("div.dc-user" + (st.fresh === "ask" ? ".d-fade" : ""), {
                text: ask.text,
            });
            if (ask.qi < 0) {
                thread.appendChild(bubble);
                thread.appendChild(
                    h("div.d-card.dc-note", null, [
                        ico("info", 14),
                        h("span", { text: t("answer.onlyStarters") }),
                    ])
                );
                return;
            }
            const qa = QAS[ask.qi];
            if (!qa) return;
            const key = "qa." + qa.id + ".";
            const v = view(ask.qi);
            const steps = traceSteps(ask.qi, v);
            const done = st.phase === DONE;
            const open = st.trace || !done;
            const running = done ? null : steps[st.phase];
            const lead = h("div.dc-lead", null, [bubble]);
            const rows: HTMLElement[] = [h("div.dc-top", null, [lead, citeHost])];
            lead.appendChild(
                h("div.dc-trace", { "data-part": "trace" }, [
                    h(
                        "button.dc-tracehead",
                        {
                            type: "button",
                            "aria-expanded": open ? "true" : "false",
                            onclick: function () {
                                if (!done) return;
                                st.trace = !st.trace;
                                paintMain();
                            },
                        },
                        [
                            ico("sparkles", 13),
                            h("span.d-trunc", {
                                text: running
                                    ? running.active
                                    : t("trace.thoughtFor", { seconds: v.seconds }),
                            }),
                            h("span.d-grow"),
                            ico(open ? "chevron-up" : "chevron-down", 13),
                        ]
                    ),
                    open
                        ? h(
                              "div.dc-tracebody",
                              null,
                              [h("span.d-label", { text: t("trace.label") })].concat(
                                  steps
                                      .filter((_, k) => done || k <= st.phase)
                                      .map(function (s, k) {
                                          const now = !done && k === st.phase;
                                          return h(
                                              "div.dc-step" +
                                                  (now ? ".is-on" : "") +
                                                  (st.fresh === "step" + k ? ".d-fade" : ""),
                                              null,
                                              [
                                                  ico(now ? s.icon : "check", 13),
                                                  h("span", null, [
                                                      now ? s.active : s.done,
                                                      s.detail && !now
                                                          ? h("span.dc-detail", { text: s.detail })
                                                          : null,
                                                  ]),
                                              ]
                                          );
                                      })
                              )
                          )
                        : null,
                ])
            );
            if (!done) {
                rows.forEach(r => thread.appendChild(r));
                return;
            }
            const fade = st.fresh === "answer" ? ".d-fade" : "";
            if (norm(ask.text) !== norm(question(ask.qi)))
                lead.appendChild(
                    h("span.d-muted.d-small", {
                        text: t("answer.sampleFor", { question: question(ask.qi) }),
                    })
                );
            lead.appendChild(
                h("div.dc-titlerow" + fade, null, [h("span.dc-title", { text: t(key + "title") })])
            );
            const p = h("p.dc-text" + fade);
            // Each part, then its citation; the catalogue says how they sit together (spaces in English, none in Chinese).
            v.cites.forEach(function (c) {
                const cite = h("button.dc-cit", {
                    type: "button",
                    "aria-pressed": st.cite === c.i ? "true" : "false",
                    "aria-label": t("answer.citation", { n: c.n, title: sourceName(c.p.s) }),
                    text: String(c.n),
                    onclick: function () {
                        openCite(c.i);
                    },
                });
                t("answer.part", { text: "\u0001", cite: "\u0002" })
                    .split(/([\u0001\u0002])/)
                    .forEach(function (piece) {
                        if (piece === "\u0001") p.appendChild(document.createTextNode(c.text));
                        else if (piece === "\u0002") p.appendChild(cite);
                        else if (piece) p.appendChild(document.createTextNode(piece));
                    });
            });
            lead.appendChild(p);
            rows.push(
                h(
                    "div.dc-ground" + fade,
                    null,
                    [
                        ico("shield-check", 14),
                        h("b", { text: t("answer.grounded", { count: v.cites.length }) }),
                    ].concat(
                        v.cites.map(function (c) {
                            return h(
                                "button.d-chip.dc-chipbtn",
                                {
                                    type: "button",
                                    "aria-pressed": st.cite === c.i ? "true" : "false",
                                    onclick: function () {
                                        openCite(c.i);
                                    },
                                },
                                [
                                    h("b", { text: String(c.n) }),
                                    h("span.d-trunc", { text: sourceName(c.p.s) }),
                                ]
                            );
                        })
                    )
                )
            );
            rows.push(
                h("div.dc-actions" + fade, { "data-part": "actions" }, [
                    h("button.d-btn", {
                        type: "button",
                        html:
                            LSIcon("bookmark", 13) + "<span>" + esc(t("actions.save")) + "</span>",
                        onclick: function () {
                            R.toast(t("actions.saveNote"));
                        },
                    }),
                    h("button.d-btn", {
                        type: "button",
                        "aria-expanded": st.share ? "true" : "false",
                        html:
                            LSIcon("share-2", 13) + "<span>" + esc(t("actions.share")) + "</span>",
                        onclick: function () {
                            st.share = !st.share;
                            st.fresh = st.share ? "pop" : "";
                            paintMain();
                        },
                    }),
                    h("button.d-btn", {
                        type: "button",
                        html:
                            LSIcon("corner-down-right", 13) +
                            "<span>" +
                            esc(t("actions.continue")) +
                            "</span>",
                        onclick: function () {
                            R.toast(t("actions.continueNote"));
                        },
                    }),
                    st.share
                        ? h(
                              "div.dc-pop" + (st.fresh === "pop" ? ".d-fade" : ""),
                              { role: "status" },
                              [
                                  ico("check", 14),
                                  h("span.dc-two", null, [
                                      h("span.d-h", { text: t("actions.sharedTitle") }),
                                      h("span.d-muted.d-small", { text: t("actions.sharedBody") }),
                                  ]),
                              ]
                          )
                        : null,
                ])
            );
            rows.forEach(r => thread.appendChild(r));
        }
        function paintCite(): void {
            citeHost.textContent = "";
            const v = shown();
            const ask = st.ask;
            const cite = v && st.cite != null ? v.cites.find(c => c.i === st.cite) : undefined;
            thread.classList.toggle("dc-cited", !!cite);
            if (!v || !ask || !cite) return;
            const src = SOURCES[cite.p.s];
            if (!src) return;
            const name = sourceName(cite.p.s);
            const key = "qa." + (QAS[ask.qi]?.id ?? "") + "." + (PART_KEYS[cite.i] ?? "") + ".";
            // The sentences around the cited one, joined as the language joins sentences.
            const quote = t("cite.excerpt", {
                before: cite.p.before ? esc(t(key + "before")) : "",
                cited: "\u0001",
                after: cite.p.after ? esc(t(key + "after")) : "",
            })
                .trim()
                .replace("\u0001", "<mark>" + esc(t(key + "cited")) + "</mark>");
            citeHost.appendChild(
                h(
                    "aside.dc-cite" + (st.fresh === "cite" ? ".d-fade" : ""),
                    {
                        "data-part": "citation",
                        "aria-live": "polite",
                        "aria-label": t("cite.label"),
                    },
                    [
                        h("div.d-row", null, [
                            ico(src.icon, 14),
                            h("span.d-h.d-trunc.d-grow", { text: name }),
                            h("button.dc-x", {
                                type: "button",
                                "aria-label": t("cite.close"),
                                html: LSIcon("x", 13),
                                onclick: function () {
                                    st.cite = null;
                                    paintMain();
                                },
                            }),
                        ]),
                        h("span.d-muted.d-small", {
                            text: t(key + "where", { file: src.file ?? "" }),
                        }),
                        h("p.d-quote", { html: quote }),
                        h("button.d-btn.dc-open", {
                            type: "button",
                            html:
                                "<span>" +
                                esc(t("cite.open", { title: name })) +
                                "</span>" +
                                LSIcon("arrow-up-right", 12),
                            onclick: function () {
                                if (opts.go) opts.go("knowledge");
                                else R.toast(t("cite.openNote", { title: name }));
                            },
                        }),
                    ]
                )
            );
        }
        function paintMain(): void {
            const v = shown();
            if (st.cite != null && !v?.cites.some(c => c.i === st.cite)) st.cite = null;
            paintThread();
            paintCite();
            paintChips();
            paintStarters();
            st.fresh = "";
            D.focus(root, PARTS[st.step]);
        }
        /** A source was ticked or unticked. `fromRail` keeps the checkbox that has focus. */
        function changed(fromRail: boolean): void {
            if (fromRail) syncRailToggle();
            else paintRail();
            paintMain();
        }

        /** Once an entrance has played, drop its class: nothing is left mid-animation. */
        function settle(): void {
            root.querySelectorAll(".d-fade").forEach(function (el) {
                el.classList.remove("d-fade");
            });
        }
        /** Show the answer to st.ask: the trace's steps one after another, then the text. */
        function reveal(animate: boolean): void {
            const ask = st.ask;
            if (!animate || !ask || ask.qi < 0) {
                st.phase = DONE;
                paintMain();
                return;
            }
            const n = traceSteps(ask.qi, view(ask.qi)).length;
            const at = n === 2 ? [450, 1000] : [400, 800, 1150];
            st.phase = 0;
            st.fresh = "ask";
            paintMain();
            at.forEach(function (ms, k) {
                tl.at(ms, function () {
                    const last = k === at.length - 1;
                    st.phase = last ? DONE : k + 1;
                    st.fresh = last ? "answer" : "step" + (k + 1);
                    paintMain();
                });
            });
            tl.at((at[at.length - 1] ?? 0) + 400, settle);
        }
        function send(): void {
            const text = input.value.trim();
            if (!text) {
                input.focus({ preventScroll: true });
                return;
            }
            tl.cancel();
            input.value = "";
            st.ask = { qi: match(text), text: text };
            st.cite = null;
            st.share = false;
            st.trace = false;
            if (st.tab === "history") paintRail();
            reveal(!opts.reduced);
        }
        function newChat(): void {
            tl.cancel();
            input.value = "";
            st.ask = null;
            st.cite = null;
            st.share = false;
            if (st.tab === "history") paintRail();
            paintMain();
        }
        function typeOut(text: string): void {
            const chars = Array.from(text);
            const every = Math.max(16, Math.min(40, Math.round(1100 / chars.length)));
            for (let k = 1; k <= chars.length; k++)
                tl.at(180 + k * every, function () {
                    input.value = chars.slice(0, k).join("");
                });
        }

        function setStep(i: number, o?: StepOptions): void {
            tl.cancel();
            const instant = !!o?.instant || opts.reduced;
            st.step = i;
            st.tab = "sources";
            st.query = "";
            search.value = "";
            st.on = SOURCES.map(() => true);
            st.rot = 0;
            st.cite = null;
            st.share = false;
            st.trace = false;
            st.phase = DONE;
            st.fresh = "";
            input.value = "";
            st.ask = i < 2 ? null : { qi: 0, text: question(0) };
            paintRail();
            if (i === 1) {
                if (instant) input.value = question(0);
                else typeOut(question(0));
            } else if (i === 2) {
                st.trace = true;
                if (!instant) {
                    reveal(true);
                    return;
                }
            } else if (i === 3) {
                st.cite = 0;
                if (!instant) st.fresh = "cite";
            } else if (i === 4) {
                st.share = true;
                if (!instant) st.fresh = "pop";
            }
            paintMain();
            if (i > 2 && !instant) tl.at(400, settle);
        }

        paintRail();
        paintMain();
        return {
            setStep: setStep,
            destroy: function () {
                tl.cancel();
            },
        };
    },
};

export default sample;
