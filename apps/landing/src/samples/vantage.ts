/*
 * Vantage sample: log the week, draft it, get it ready, record the decision,
 * check in a week later. Steps match the Vantage journey:
 * 0 evidence · 1 draft · 2 ready · 3 decision · 4 checkin.
 * Vantage reads only the evidence, numbers and commitments logged in it, so
 * nothing here comes from the workspace's sources. Vantage is a beta app.
 *
 * Words come from src/messages/<locale>/samples/vantage.json through opts.t.
 * Names, numbers and web addresses stay here; anything in a language (topics,
 * evidence, metric names, dates) is in the catalogue. The weekly update is
 * Markdown the app writes in English whatever the interface language
 * (pipelines/src/vantage/update.ts), so its frame is English in both
 * catalogues; the topics inside it are the founder's own words.
 */
import { LSIcon } from "./icons";
import { D, R, type Kid, type Sample, type StepOptions } from "./runtime";

const h = R.h;
const esc = R.esc;

type TabKey = "week" | "agenda" | "commit" | "evidence" | "metrics";
type Basis = "observed" | "interpretation" | "suggestion" | "unknown" | "conflict";
type Kind = "note" | "interview" | "link" | "claim" | "document";
type Status = "open" | "done" | "missed" | "dropped";
type Answer = "suggested" | "kept" | "ignored";
type Agenda = "draft" | "ready" | "held";
type MetricId = "signups" | "finished" | "activation" | "users";

/** A source is a catalogue entry under data.sources, or kept as it is (a web address). */
type Source = { t: string } | string;

interface Evidence {
    kind: Kind;
    source: Source;
    /** Catalogue entry under data.dates. */
    date: string;
    /** The same date as the app stores it, for the weekly update. */
    iso: string;
    shared: boolean;
}
interface NumberRow {
    metric: MetricId;
    value: string;
    /** Catalogue entry under data.dates. */
    period: string;
    source: string;
    /** The row has a note (data.metrics.<metric>Note). */
    note?: boolean;
}
interface Fact {
    basis: Basis;
    /** The evidence this fact cites (index into EVIDENCE). */
    cites?: number;
}
interface TopicState {
    status: Answer;
    decided: boolean;
    decision: string;
}
interface Commitment {
    topic: number;
    action: string;
    owner: string;
    test: string;
    status: Status;
}
interface Week {
    step: number;
    tab: TabKey;
    drafted: boolean;
    /** How many drafted topics have arrived. */
    shown: number;
    topics: TopicState[];
    agenda: Agenda;
    /** The topic whose decision form is open. */
    form: number | null;
    commits: Commitment[];
    /** Step 4 is a week later. */
    later: boolean;
    /** Which of the two disagreeing user counts was kept. */
    keep: number | null;
    /** The topic card that has just arrived. */
    fresh: number;
}
interface BtnOptions {
    primary?: boolean;
    ghost?: boolean;
    icon?: string;
    k?: string;
    off?: boolean;
}

D.css(
    "vantage",
    [
        ".dv-app{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}",
        ".dv-tabs{display:flex;flex-wrap:wrap;align-items:center;gap:2px;padding:0 10px;border-bottom:1px solid var(--line)}",
        ".dv-tab{padding:8px 10px 7px;margin-bottom:-1px;border-bottom:2px solid transparent;font-size:12.5px;color:var(--ink-3);white-space:nowrap}",
        ".dv-tab:hover{color:var(--ink)}",
        ".dv-tab[aria-selected=true]{color:var(--ink);font-weight:500;border-bottom-color:var(--accent)}",
        ".dv-cols{display:flex;flex:1 1 462px;min-height:0}",
        /* the week's four steps */
        ".dv-steps{width:178px;display:flex;flex-direction:column;gap:10px;padding:12px 10px;overflow:auto}",
        ".dv-steps>.dv-note{margin-top:auto}",
        ".dv-stepper{display:flex;flex-direction:column}",
        ".dv-step{position:relative;display:flex;gap:9px;padding-bottom:14px}",
        ".dv-step:last-child{padding-bottom:0}",
        ".dv-step:not(:last-child)::before{content:'';position:absolute;left:9px;top:21px;bottom:1px;width:1px;background:var(--line)}",
        ".dv-num{width:19px;height:19px;border-radius:50%;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--line);font-family:var(--font-mono);font-size:10.5px;color:var(--ink-3);background:var(--bg-2)}",
        ".dv-step.dv-done .dv-num{border-color:transparent;background:var(--ok-soft);color:var(--ok-ink)}",
        ".dv-step.dv-now .dv-num{border-color:transparent;background:var(--accent);color:var(--accent-fg)}",
        ".dv-step b{display:block;font-size:12.5px;font-weight:500;line-height:1.3;color:var(--ink-2)}",
        ".dv-step.dv-now b,.dv-step.dv-done b{color:var(--ink)}",
        ".dv-step span span{display:block;font-size:11.5px;color:var(--ink-3)}",
        /* the screens */
        ".dv-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:auto;padding:10px}",
        ".dv-screen{flex:1 0 auto;display:flex;flex-direction:column;gap:7px;padding:4px}",
        ".dv-headrow{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}",
        ".dv-h{font-size:15px;font-weight:600;letter-spacing:var(--ls-tight);color:var(--ink)}",
        ".dv-h em{font-style:normal;color:var(--accent-ink)}",
        ".dv-acts{display:flex;flex-wrap:wrap;gap:5px;margin-left:auto}",
        ".dv-acts .d-btn,.dv-top .d-btn,.dv-row .d-btn,.dv-choices .d-btn{padding:4px 9px}",
        ".dv-tag{display:inline-flex;align-items:center;height:19px;padding:0 6px;border:1px solid var(--line);border-radius:var(--r-sm);font-size:11px;font-weight:500;color:var(--ink-3);white-space:nowrap;flex-shrink:0}",
        ".dv-tag--conflict{border-color:color-mix(in oklch,var(--warn) 45%,transparent);color:var(--warn-ink)}",
        ".dv-tag--unknown{border-style:dashed}",
        ".dv-ref{display:inline-flex;align-items:center;gap:5px;padding:0 6px;border-radius:var(--r-sm);background:var(--panel-2);font-size:11px;color:var(--ink-2);white-space:nowrap}",
        ".dv-ref i{font-style:normal;font-family:var(--font-mono);font-size:10.5px;color:var(--ink-3)}",
        ".dv-strong{display:block;color:var(--ink)}",
        ".dv-title{font-weight:500;color:var(--ink)}",
        ".dv-ok{background:var(--ok-soft);color:var(--ok-ink)}",
        /* topics */
        ".dv-topics{display:flex;flex-direction:column;gap:7px;padding:2px}",
        ".dv-topic{display:flex;flex-direction:column;gap:4px;padding:7px 11px 9px}",
        ".dv-top{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}",
        ".dv-top>b{font-size:13.5px}",
        ".dv-mark{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:500;color:var(--accent-ink)}",
        ".dv-mark--warn{color:var(--warn-ink)}",
        ".dv-fact{display:grid;grid-template-columns:92px minmax(0,1fr);gap:8px;align-items:baseline;font-size:12.5px;line-height:1.4;color:var(--ink-2)}",
        ".dv-fact b{font-weight:600;color:var(--ink)}",
        ".dv-drafting{padding:12px;border:1px dashed var(--line);border-radius:var(--r-md);color:var(--ink-2)}",
        ".dv-row{display:flex;align-items:center;gap:9px;padding:7px 10px;min-width:0}",
        ".dv-n{width:18px;font-family:var(--font-mono);font-size:11px;color:var(--ink-3);flex-shrink:0}",
        ".dv-rowtext{flex:1;min-width:0;display:flex;flex-direction:column;line-height:1.35}",
        ".dv-list{border:1px solid var(--line);border-radius:var(--r-md);background:var(--panel)}",
        /* the decision form */
        ".dv-form{display:flex;flex-direction:column;gap:5px;margin:0 10px 6px 37px;padding:7px 12px 8px;border:1px solid var(--line);background:var(--bg-2)}",
        ".d-root .dv-form,.d-root .dv-ready,.d-root .dv-ring{border-radius:var(--r-md)}",
        ".dv-field{display:flex;flex-direction:column;gap:2px;min-width:0}",
        ".dv-field label{font-size:11.5px;font-weight:500;color:var(--ink-2)}",
        ".dv-field .d-input{padding:4px 8px}",
        ".dv-two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);gap:8px}",
        ".dv-ready{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;padding:8px 10px;border:1px solid var(--line);background:var(--panel)}",
        ".dv-ready>.d-row{flex:1 1 100%;flex-wrap:wrap}",
        /* commitments, evidence, metrics */
        ".dv-commit{display:flex;flex-direction:column;gap:5px;padding:10px 12px}",
        ".dv-choices{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding-top:7px;border-top:1px solid var(--line-2)}",
        ".dv-choices>.d-label{margin-right:4px}",
        ".dv-update{flex:1 1 0px;min-height:96px;margin:0;padding:8px 10px;overflow:auto;border:1px solid var(--line);border-radius:var(--r-md);background:var(--bg-sunk);font-family:var(--font-mono);font-size:11px;line-height:1.5;color:var(--ink-2);white-space:pre-wrap}",
        ".dv-split{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(0,1fr);gap:10px;align-items:start}",
        ".dv-ev{display:flex;gap:9px;padding:6px 10px;align-items:baseline;min-width:0}",
        ".dv-kind{width:70px;flex-shrink:0}",
        ".dv-meta{gap:6px}",
        ".dv-meta>.d-mono{white-space:nowrap;flex-shrink:0}",
        ".dv-meta>.d-row{gap:3px;flex-shrink:0}",
        ".dv-conflict{display:flex;flex-direction:column;gap:5px;padding:9px 12px;border:1px solid color-mix(in oklch,var(--warn) 40%,transparent);border-radius:var(--r-md);background:var(--warn-soft);color:var(--ink)}",
        ".dv-conflict>.d-row{flex-wrap:wrap;gap:6px}",
        ".dv-tablebox{overflow:auto;border:1px solid var(--line);border-radius:var(--r-md)}",
        ".dv-tablebox td{white-space:nowrap}",
        ".dv-tablebox th,.dv-tablebox td{padding:6px 9px}",
        ".dv-tablebox tr:last-child td{border-bottom:0}",
        ".dv-ignored{gap:2px}",
        ".dv-ignored>.d-row{padding:0 10px}",
        /* medium: the steps run across the top; narrow: everything stacks */
        "@container demo (max-width:860px){.dv-cols{flex-direction:column;flex-basis:auto}.dv-steps{width:auto;flex-shrink:0;gap:5px;padding:8px 12px 7px;border-right:0;border-bottom:1px solid var(--line);overflow:visible}.dv-stepper{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}.dv-step{padding-bottom:0}.dv-step:not(:last-child)::before{display:none}.dv-split{grid-template-columns:minmax(0,1.15fr) minmax(0,1fr)}}",
        "@container demo (min-width:561px) and (max-width:860px){.dv-steps>.d-label,.dv-steps>.dv-note,.dv-step span span{display:none}.dv-main{flex:1 1 462px}}",
        "@container demo (min-width:561px) and (max-width:640px){.dv-main{flex-basis:510px}}",
        "@container demo (min-width:561px) and (max-width:700px){.dv-topic .dv-ref{display:none}}",
        "@container demo (max-width:560px){.dv-stepper{grid-template-columns:1fr 1fr}.dv-main{flex:none;min-height:680px;overflow:visible}.dv-split{grid-template-columns:minmax(0,1fr)}.dv-fact{display:block}.dv-fact .dv-tag{margin-right:6px}.dv-topic .dv-mark,.dv-topic .dv-mark+span{display:none}.dv-topic b{flex:1 1 100%}.dv-two{grid-template-columns:minmax(0,1fr)}.dv-form{margin-left:10px}.dv-tab{padding-left:7px;padding-right:7px}}",
    ].join("")
);

const TABS: TabKey[] = ["week", "agenda", "commit", "evidence", "metrics"];
/** The screen each step of the journey opens on. */
const STEP_TAB: TabKey[] = ["evidence", "week", "agenda", "agenda", "commit"];
const PARTS = ["evidence", "draft", "ready", "decision", "checkin"];
/** Who owns the commitments in this sample. */
const OWNER = "Dana";
/** How many metrics are defined: sign-ups, finished onboarding, activation, users. */
const METRICS = 4;

/** The week's evidence; titles and bodies are under data.evidence.e<n>. */
const EVIDENCE: Evidence[] = [
    { kind: "note", source: { t: "analytics" }, date: "nov13", iso: "2026-11-13", shared: true },
    { kind: "interview", source: { t: "priya" }, date: "nov12", iso: "2026-11-12", shared: false },
    { kind: "link", source: "help.example.com", date: "nov11", iso: "2026-11-11", shared: true },
    { kind: "claim", source: { t: "deck" }, date: "nov10", iso: "2026-11-10", shared: true },
    { kind: "document", source: { t: "dana" }, date: "nov9", iso: "2026-11-09", shared: false },
];
/** The numbers on file. The last two disagree. */
const NUMBERS: NumberRow[] = [
    { metric: "signups", value: "40", period: "week", source: "analytics" },
    { metric: "finished", value: "6", period: "week", source: "analytics" },
    { metric: "activation", value: "15%", period: "week", source: "analytics", note: true },
    { metric: "users", value: "940", period: "nov15", source: "analytics" },
    { metric: "users", value: "1,200", period: "nov15", source: "deck" },
];
/**
 * The week's three drafted topics. Each fact's words are under
 * data.topics.t<n>.f<k>, except the conflict, which is the two numbers.
 */
const TOPICS: Fact[][] = [
    [{ basis: "observed", cites: 0 }, { basis: "interpretation" }, { basis: "suggestion" }],
    [{ basis: "conflict" }, { basis: "interpretation" }, { basis: "suggestion" }],
    [{ basis: "observed", cites: 2 }, { basis: "unknown" }, { basis: "suggestion" }],
];
const STATUS_BADGE: Record<Status, string> = {
    open: ".d-badge--accent",
    done: ".d-badge--ok",
    missed: ".d-badge--danger",
    dropped: "",
};
const CHECK_ICON: Record<Exclude<Status, "open">, string> = {
    done: "check",
    missed: "x",
    dropped: "minus",
};
/** Han characters and full-width punctuation: Chinese sets no space between them (as the app's PageHeader). */
const CJK_END = /[　-〿㐀-鿿＀-￯]$/;
const CJK_START = /^[　-〿㐀-鿿＀-￯]/;

let seq = 0;

const sample: Sample = {
    steps: 5,
    mount: function (root, opts) {
        const t = opts.t;
        seq += 1;
        const uid = "dv" + String(seq);
        const tl = D.timeline();
        const frame = D.frame(root, {
            icon: "mark:vantage",
            title: t("app.title"),
            tag: t("app.tag"),
        });
        const toast = R.toast;

        /* ── The sample's own words ── */
        function topicTitle(i: number): string {
            return t("data.topics.t" + String(i) + ".title");
        }
        function sourceOf(s: Source): string {
            return typeof s === "string" ? s : t("data.sources." + s.t);
        }
        function metricName(m: MetricId): string {
            return t("data.metrics." + m);
        }
        function conflictText(): string {
            const a = NUMBERS[3];
            const b = NUMBERS[4];
            if (!a || !b) return "";
            return t("data.conflict", {
                name: metricName("users"),
                a: a.value,
                sourceA: t("data.sources." + a.source),
                b: b.value,
                sourceB: t("data.sources." + b.source),
            });
        }
        function factText(i: number, k: number): string {
            const f = TOPICS[i]?.[k];
            if (!f) return "";
            return f.basis === "conflict"
                ? conflictText()
                : t("data.topics.t" + String(i) + ".f" + String(k));
        }
        /** The question a topic asks the meeting: its suggestion. */
        function question(i: number): string {
            const facts = TOPICS[i] ?? [];
            const k = facts.findIndex(f => f.basis === "suggestion");
            return k < 0 ? "" : factText(i, k);
        }
        function decidedText(i: number): string {
            return t("data.topics.t" + String(i) + ".decided");
        }
        function list(items: string[]): string {
            return new Intl.ListFormat(opts.locale, { type: "conjunction" }).format(items);
        }
        /** What the draft reads; like the app, a count of nothing is left out. */
        function reading(): string {
            const open = st.commits.filter(c => c.status === "open").length;
            return t("week.reading", {
                evidence: EVIDENCE.length,
                metrics: METRICS,
                commitments: open,
            });
        }

        /** The week as it stands at each step of the journey. */
        function week(step: number): Week {
            const kept = step >= 2;
            return {
                step: step,
                tab: STEP_TAB[step] ?? "week",
                drafted: step >= 1,
                shown: step >= 1 ? 3 : 0,
                topics: [
                    {
                        status: kept ? "kept" : "suggested",
                        decided: step === 4,
                        decision: decidedText(0),
                    },
                    { status: kept ? "kept" : "suggested", decided: false, decision: "" },
                    { status: kept ? "ignored" : "suggested", decided: false, decision: "" },
                ],
                agenda: step < 2 ? "draft" : step === 2 ? "ready" : "held",
                form: step === 3 ? 0 : null,
                commits:
                    step === 4
                        ? [
                              {
                                  topic: 0,
                                  action: t("data.topics.t0.action"),
                                  owner: OWNER,
                                  test: t("data.topics.t0.test"),
                                  status: "open",
                              },
                          ]
                        : [],
                later: step === 4,
                keep: null,
                fresh: -1,
            };
        }
        let st = week(1);

        function kept(): TopicState[] {
            return st.topics.filter(x => x.status === "kept");
        }
        /** Rebuild a region, keeping keyboard focus on the control that was focused. */
        function redraw(box: HTMLElement, kids: (HTMLElement | null)[]): void {
            const a = document.activeElement;
            const key = a && box.contains(a) ? a.getAttribute("data-k") : null;
            box.textContent = "";
            kids.forEach(k => {
                if (k) box.appendChild(k);
            });
            const again = key ? box.querySelector<HTMLElement>('[data-k="' + key + '"]') : null;
            again?.focus();
        }
        function btn(label: string, fn: () => void, o: BtnOptions = {}): HTMLElement {
            return h(
                "button.d-btn" + (o.primary ? ".d-btn--primary" : o.ghost ? ".d-btn--ghost" : ""),
                {
                    type: "button",
                    "data-k": o.k ?? label,
                    disabled: o.off,
                    html: (o.icon ? LSIcon(o.icon, 12) : "") + "<span>" + esc(label) + "</span>",
                    onclick: fn,
                }
            );
        }
        function tag(label: string, mod?: string): HTMLElement {
            return h("span.dv-tag" + (mod ? ".dv-tag--" + mod : ""), { text: label });
        }
        function title(plain: string, accent: string): HTMLElement {
            const gap = CJK_END.test(plain) && CJK_START.test(accent) ? "" : " ";
            return h("div.dv-h", null, [plain + gap, h("em", { text: accent })]);
        }
        function soon(note: string): () => void {
            return function () {
                toast(t(note));
            };
        }

        /* ── Chrome: the screens across the top, the week's steps on the left ── */
        const tabBtns = TABS.map((k, i) =>
            h("button.dv-tab", {
                type: "button",
                role: "tab",
                id: uid + "-t" + String(i),
                "aria-controls": uid + "-main",
                text: t("tabs." + k),
                onclick: function () {
                    go(k);
                },
            })
        );
        const stepper = h("ol.dv-stepper", { "aria-label": t("steps.label") });
        const main = h("div.dv-main", {
            role: "tabpanel",
            id: uid + "-main",
            "aria-live": "polite",
        });
        frame.body.appendChild(
            h("div.dv-app", null, [
                h(
                    "div.dv-tabs",
                    {
                        role: "tablist",
                        "aria-label": t("tabs.label"),
                        onkeydown: function (e: Event) {
                            const key = (e as KeyboardEvent).key;
                            const by = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
                            if (!by) return;
                            e.preventDefault();
                            const next = (TABS.indexOf(st.tab) + by + TABS.length) % TABS.length;
                            const k = TABS[next];
                            if (!k) return;
                            go(k);
                            tabBtns[next]?.focus();
                        },
                    },
                    tabBtns
                ),
                h("div.dv-cols", null, [
                    h("div.d-side.dv-steps", null, [
                        h("span.d-label", { text: t("steps.label") }),
                        stepper,
                        h("span.d-muted.d-small.dv-note", { text: t("steps.note") }),
                    ]),
                    main,
                ]),
            ])
        );

        function paintSteps(): void {
            const waiting = st.topics.filter(x => x.status === "suggested").length;
            const k = kept();
            const decided = k.filter(x => x.decided).length;
            const held = st.agenda === "held";
            const steps: [string, string, boolean][] = [
                [
                    t("steps.review"),
                    !st.drafted
                        ? t("steps.noAgenda")
                        : waiting
                          ? t("steps.reviewWaiting", { count: waiting })
                          : t("steps.allAnswered"),
                    st.drafted && !waiting,
                ],
                [
                    t("steps.ready"),
                    t("steps.readyDetail", { count: k.length }),
                    st.agenda !== "draft",
                ],
                [t("steps.hold"), held ? t("steps.held") : t("steps.holdPending"), held],
                [
                    t("steps.commit"),
                    k.length
                        ? t("steps.commitDetail", { decided: decided, kept: k.length })
                        : t("steps.nothingToDecide"),
                    k.length > 0 && decided === k.length,
                ],
            ];
            const now = steps.findIndex(s => !s[2]);
            redraw(
                stepper,
                steps.map((s, i) =>
                    h(
                        "li.dv-step" + (s[2] ? ".dv-done" : i === now ? ".dv-now" : ""),
                        { "aria-current": i === now ? "step" : null },
                        [
                            h(
                                "span.dv-num",
                                s[2]
                                    ? {
                                          html: LSIcon("check", 11),
                                          role: "img",
                                          "aria-label": t("steps.done"),
                                      }
                                    : { text: String(i + 1) }
                            ),
                            h("span", null, [h("b", { text: s[0] }), h("span", { text: s[1] })]),
                        ]
                    )
                )
            );
        }

        /* ── This week ── */
        function topicCard(i: number, fresh: boolean): HTMLElement {
            const facts = TOPICS[i] ?? [];
            return h(
                "div.d-card.dv-topic" + (fresh ? ".d-fade" : ""),
                { role: "group", "aria-label": topicTitle(i) },
                [
                    h("div.dv-top", null, [
                        h("b", { text: topicTitle(i) }),
                        h("span.dv-mark", {
                            html:
                                LSIcon("sparkles", 12) +
                                "<span>" +
                                esc(t("week.forMeeting")) +
                                "</span>",
                        }),
                        h("span.d-muted.d-small.d-grow", { text: t("week.aiDraft") }),
                        btn(
                            t("week.addToAgenda"),
                            function () {
                                answer(i, "kept");
                            },
                            { primary: true, icon: "check", k: "add" + String(i) }
                        ),
                        btn(
                            t("week.ignore"),
                            function () {
                                answer(i, "ignored");
                            },
                            { ghost: true, icon: "x", k: "ign" + String(i) }
                        ),
                    ]),
                    ...facts.map((f, k) => {
                        const ev = f.cites == null ? undefined : EVIDENCE[f.cites];
                        const kids: Kid[] = [];
                        if (f.basis === "conflict")
                            kids.push(h("b", { text: t("week.conflictKicker") }), " ");
                        kids.push(factText(i, k) + " ");
                        if (ev && f.cites != null)
                            kids.push(
                                h("span.dv-ref", null, [
                                    h("span", {
                                        text: t("data.evidence.e" + String(f.cites) + ".title"),
                                    }),
                                    h("i", { text: t("data.dates." + ev.date) }),
                                ])
                            );
                        return h("div.dv-fact", null, [
                            h("span", null, [tag(t("basis." + f.basis), f.basis)]),
                            h("span", null, kids),
                        ]);
                    }),
                ]
            );
        }
        function weekScreen(): HTMLElement {
            const waiting: number[] = [];
            st.topics.forEach((x, i) => {
                if (x.status === "suggested" && i < st.shown) waiting.push(i);
            });
            const left = st.topics.filter(x => x.status === "suggested").length;
            const range = t("data.dates.nextWeek");
            let body: HTMLElement;
            if (!st.drafted)
                body = h("div.dv-drafting", { "data-part": "draft" }, [
                    h("b.dv-strong", { text: t("week.noAgendaTitle", { range: range }) }),
                    t("week.noAgendaBody", { reading: reading() }),
                ]);
            else if (st.shown < 3 && !waiting.length)
                body = h("div.dv-drafting", { "data-part": "draft", role: "status" }, [
                    h("span.dv-mark", {
                        html:
                            LSIcon("sparkles", 12) + "<span>" + esc(t("week.drafting")) + "</span>",
                    }),
                    h("div", {
                        text: t("week.draftingReading", { reading: reading(), range: range }),
                    }),
                ]);
            else if (!left)
                body = h("div.dv-drafting.d-row", { "data-part": "draft" }, [
                    h("span.d-avatar.dv-ok", { html: LSIcon("check", 12) }),
                    h("span.d-grow", null, [
                        h("b.dv-strong", { text: t("week.caughtUp") }),
                        t("week.caughtUpBody"),
                    ]),
                    btn(
                        t("week.openAgenda"),
                        function () {
                            go("agenda");
                        },
                        { icon: "arrow-right" }
                    ),
                ]);
            else
                body = h(
                    "div.dv-topics",
                    { "data-part": "draft" },
                    waiting.map(i => topicCard(i, i === st.fresh))
                );
            const onAgenda = st.topics
                .map((x, i) => (x.status === "kept" ? topicTitle(i) : null))
                .filter((x): x is string => x !== null);
            return h("div.dv-screen", null, [
                h("div.dv-headrow", null, [
                    title(t("week.title"), t("week.accent")),
                    h("div.dv-acts", null, [
                        btn(t("week.draft"), draft, {
                            icon: "wand-sparkles",
                            primary: !st.drafted,
                            k: "draft",
                        }),
                        btn(
                            t("week.addEvidence"),
                            function () {
                                go("evidence");
                            },
                            { icon: "plus", k: "addev" }
                        ),
                    ]),
                ]),
                h("p.d-muted.d-small", {
                    text:
                        st.drafted && left
                            ? t("week.fromWaiting", { reading: reading(), count: left })
                            : t("week.from", { reading: reading() }),
                }),
                body,
                onAgenda.length && left
                    ? h("p.d-small.d-muted", {
                          text: t("week.onAgendaList", { titles: list(onAgenda) }),
                      })
                    : null,
            ]);
        }

        /* ── Agenda ── */
        function agendaScreen(): HTMLElement {
            const k = kept();
            const decided = k.filter(x => x.decided).length;
            const rows: HTMLElement[] = [];
            let n = 0;
            st.topics.forEach((x, i) => {
                if (x.status !== "kept") return;
                n++;
                const first = TOPICS[i]?.[0];
                rows.push(
                    h("div.dv-row", null, [
                        h("span.dv-n", { text: String(n) }),
                        h("span.dv-rowtext", null, [
                            h("b.dv-title", { text: topicTitle(i) }),
                            st.form == null && first
                                ? h("span.d-row.d-small", { style: "gap:6px;margin:2px 0" }, [
                                      tag(t("basis." + first.basis), first.basis),
                                      h("span.d-trunc", { text: factText(i, 0) }),
                                  ])
                                : null,
                            h("span.d-small.d-muted.d-trunc", {
                                text: x.decided
                                    ? t("agenda.decidedLine", { decision: x.decision })
                                    : t("agenda.questionLine", { question: question(i) }),
                            }),
                        ]),
                        x.decided
                            ? h("span.d-badge.d-badge--ok", {
                                  html:
                                      LSIcon("check", 10) +
                                      "<span>" +
                                      esc(t("agenda.decidedOpened")) +
                                      "</span>",
                              })
                            : st.form === i
                              ? null
                              : btn(
                                    t("agenda.recordDecision"),
                                    function () {
                                        st.form = i;
                                        paint();
                                    },
                                    { k: "rec" + String(i) }
                                ),
                    ])
                );
                if (st.form === i) rows.push(decisionForm(i));
            });
            const ignored: number[] = [];
            st.topics.forEach((x, i) => {
                if (x.status === "ignored") ignored.push(i);
            });
            const badge =
                st.agenda === "draft"
                    ? ""
                    : st.agenda === "ready"
                      ? ".d-badge--ok"
                      : ".d-badge--info";
            return h("div.dv-screen", null, [
                h("div.dv-ready", { "data-part": "ready" }, [
                    h("div.d-row", null, [
                        title(t("agenda.title"), t("agenda.accent")),
                        h("span.d-badge" + badge, { text: t("agenda.status." + st.agenda) }),
                    ]),
                    h("span.d-muted.d-small", {
                        text: t("agenda.subCounts", {
                            count: k.length,
                            decided: decided,
                            shared: k.length,
                        }),
                    }),
                    h("div.dv-acts", null, [
                        st.agenda === "held"
                            ? null
                            : btn(
                                  t("agenda.markReady"),
                                  function () {
                                      st.agenda = "ready";
                                      paint();
                                  },
                                  {
                                      primary: st.agenda === "draft",
                                      icon: "check",
                                      off: st.agenda !== "draft" || !k.length,
                                      k: "ready",
                                  }
                              ),
                        st.agenda === "draft"
                            ? null
                            : btn(
                                  t("agenda.backToDraft"),
                                  function () {
                                      st.agenda = "draft";
                                      st.form = null;
                                      paint();
                                  },
                                  { ghost: true, k: "back" }
                              ),
                        st.agenda === "ready"
                            ? btn(
                                  t("agenda.meetingHeld"),
                                  function () {
                                      st.agenda = "held";
                                      paint();
                                  },
                                  { primary: true, k: "held" }
                              )
                            : null,
                    ]),
                ]),
                k.length && st.form == null
                    ? h("div.d-row", null, [
                          h("span.d-label", { text: t("agenda.onAgenda") }),
                          h("span.d-muted.d-small", {
                              text: t("agenda.ofFive", { count: k.length }),
                          }),
                      ])
                    : null,
                k.length
                    ? h("div.dv-list.d-list", null, rows)
                    : h("p.dv-drafting", { text: t("agenda.empty") }),
                ignored.length && st.form == null
                    ? h("div.d-col.dv-ignored", null, [
                          h("span.d-label", { text: t("agenda.ignored") }),
                          ...ignored.map(i =>
                              h("div.d-row", null, [
                                  h("span.d-muted.d-grow.d-trunc", { text: topicTitle(i) }),
                                  btn(
                                      t("agenda.undo"),
                                      function () {
                                          answer(i, "suggested");
                                      },
                                      { ghost: true, icon: "undo-2", k: "undo" + String(i) }
                                  ),
                              ])
                          ),
                      ])
                    : null,
            ]);
        }
        function decisionForm(i: number): HTMLElement {
            const n = String(i);
            const id = uid + "-f";
            function field(key: string, label: string, value: string): HTMLElement {
                const input = h("input.d-input", {
                    type: "text",
                    id: id + key,
                    "data-k": "f" + key,
                    maxlength: "120",
                }) as HTMLInputElement;
                input.value = value;
                return h("div.dv-field", null, [h("label", { for: id + key, text: label }), input]);
            }
            const open = h("input.d-check", {
                type: "checkbox",
                id: id + "open",
                "data-k": "fopen",
                checked: true,
            }) as HTMLInputElement;
            const form = h(
                "form.dv-form",
                { "data-part": "decision", "aria-label": t("decision.title") },
                [
                    h("span.d-h", { text: t("decision.title") }),
                    field("d", t("decision.decided"), decidedText(i)),
                    h("label.d-row", { for: id + "open" }, [
                        open,
                        h("span", { text: t("decision.openCommitment"), style: "font-weight:500" }),
                        h("span.d-muted.d-small.d-trunc", {
                            text: t("decision.openCommitmentHint"),
                        }),
                    ]),
                    field("a", t("decision.action"), t("data.topics.t" + n + ".action")),
                    h("div.dv-two", null, [
                        field("o", t("decision.owner"), OWNER),
                        field("t", t("decision.test"), t("data.topics.t" + n + ".test")),
                    ]),
                    h("div.d-row", null, [
                        h("button.d-btn.d-btn--primary", {
                            type: "submit",
                            "data-k": "record",
                            text: t("decision.record"),
                        }),
                        btn(
                            t("decision.cancel"),
                            function () {
                                st.form = null;
                                paint();
                            },
                            { ghost: true, k: "cancel" }
                        ),
                    ]),
                ]
            );
            form.addEventListener("submit", function (e) {
                e.preventDefault();
                const read = (key: string, fallback: string): string => {
                    const v =
                        form.querySelector<HTMLInputElement>("#" + id + key)?.value.trim() ?? "";
                    return v.length ? v : fallback;
                };
                const topic = st.topics[i];
                if (!topic) return;
                topic.decided = true;
                topic.decision = read("d", decidedText(i));
                if (open.checked)
                    st.commits.push({
                        topic: i,
                        action: read("a", t("data.topics.t" + n + ".action")),
                        owner: read("o", OWNER),
                        test: read("t", t("data.topics.t" + n + ".test")),
                        status: "open",
                    });
                st.form = null;
                paint();
                toast(open.checked ? t("decision.recordedWithCommitment") : t("decision.recorded"));
            });
            return form;
        }

        /* ── Commitments ── */
        /** The weekly update in the shape the app copies: shared topics and commitments only. */
        function update(): string {
            const out = [t("update.head"), "", t("update.topics"), ""];
            st.topics.forEach((x, i) => {
                if (x.status === "ignored") return;
                const facts = TOPICS[i] ?? [];
                out.push(t("update.topic", { title: topicTitle(i) }), "");
                facts.forEach((f, k) => {
                    if (f.basis !== "observed") return;
                    const ev = f.cites == null ? undefined : EVIDENCE[f.cites];
                    out.push(
                        t("update.happened"),
                        ev && f.cites != null
                            ? t("update.fact", {
                                  text: factText(i, k),
                                  ref: t("data.evidence.e" + String(f.cites) + ".title"),
                                  date: ev.iso,
                              })
                            : t("update.item", { text: factText(i, k) }),
                        ""
                    );
                });
                facts.forEach((f, k) => {
                    if (f.basis === "interpretation")
                        out.push(t("update.why", { text: factText(i, k) }), "");
                });
                facts.forEach((f, k) => {
                    if (f.basis === "conflict")
                        out.push(
                            t("update.conflicting"),
                            t("update.item", { text: factText(i, k) }),
                            ""
                        );
                });
                facts.forEach((f, k) => {
                    if (f.basis === "unknown")
                        out.push(
                            t("update.unknown"),
                            t("update.item", { text: factText(i, k) }),
                            ""
                        );
                });
                out.push(
                    x.decided
                        ? t("update.decision", { text: x.decision })
                        : t("update.openDecision", { text: question(i) }),
                    ""
                );
            });
            if (st.commits.length) {
                out.push(t("update.commitments"), "");
                st.commits.forEach(c => {
                    out.push(
                        c.status === "open"
                            ? t("update.open", {
                                  action: c.action,
                                  owner: c.owner,
                                  date: "2026-11-22",
                              })
                            : t("update.resolved", {
                                  mark: c.status === "done" ? "x" : " ",
                                  action: c.action,
                                  owner: c.owner,
                                  status: c.status,
                              })
                    );
                });
                out.push("");
            }
            out.push(t("update.rule"), t("update.footer"));
            return out.join("\n");
        }
        function commitScreen(): HTMLElement {
            const open = st.commits.filter(c => c.status === "open").length;
            const preview = h("div.dv-update", {
                tabindex: "0",
                role: "group",
                "aria-label": t("commit.updateAria"),
            });
            preview.textContent = update();
            const cards = st.commits.map((c, n) => {
                const choices: HTMLElement[] =
                    c.status === "open"
                        ? (["done", "missed", "dropped"] as const).map(s =>
                              btn(
                                  t("status." + s),
                                  function () {
                                      checkIn(c, s);
                                  },
                                  { k: s + String(n), icon: CHECK_ICON[s] }
                              )
                          )
                        : [
                              h("span.d-small.d-muted.d-grow", {
                                  text: t("commit.marked." + c.status),
                              }),
                              btn(
                                  t("commit.reopen"),
                                  function () {
                                      checkIn(c, "open");
                                  },
                                  { ghost: true, icon: "rotate-ccw", k: "re" + String(n) }
                              ),
                          ];
                return h(
                    "div.d-card.dv-commit",
                    { role: "group", "aria-label": t("commit.cardAria") },
                    [
                        h("div.d-row", null, [
                            h("b.d-grow.dv-title", { text: c.action }),
                            h("span.d-badge" + STATUS_BADGE[c.status], {
                                text: t("status." + c.status),
                            }),
                        ]),
                        h("span.d-small.d-muted", {
                            text: st.later
                                ? t("commit.lineWasDue", {
                                      owner: c.owner,
                                      topic: topicTitle(c.topic),
                                  })
                                : t("commit.lineDue", {
                                      owner: c.owner,
                                      topic: topicTitle(c.topic),
                                      days: 7,
                                  }),
                        }),
                        h("span", { text: t("commit.test", { test: c.test }) }),
                        st.later && c.topic === 0
                            ? h("span.d-small", null, [
                                  h("span.dv-ref", null, [
                                      h("span", { text: t("commit.measured") }),
                                      h("i", { text: t("data.sources.analytics") }),
                                  ]),
                              ])
                            : null,
                        h("div.dv-choices", { role: "group", "aria-label": t("commit.checkIn") }, [
                            h("span.d-label", { text: t("commit.checkIn") }),
                            ...choices,
                        ]),
                    ]
                );
            });
            const sub = st.later ? "commit.subLater" : "commit.sub";
            return h("div.dv-screen.dv-ring", { "data-part": "checkin" }, [
                h("div.dv-headrow", null, [
                    title(t("commit.title"), t("commit.accent")),
                    h("div.dv-acts", null, [
                        btn(t("commit.copy"), soon("commit.copyNote"), { icon: "copy", k: "copy" }),
                    ]),
                ]),
                h("p.d-muted.d-small", {
                    text: t(sub, { count: open, resolved: st.commits.length - open }),
                }),
                ...(cards.length
                    ? cards
                    : [
                          h("div.dv-drafting", null, [
                              h("b.dv-strong", { text: t("commit.emptyTitle") }),
                              t("commit.emptyBody"),
                          ]),
                      ]),
                h("div.d-row", null, [
                    h("span.d-label", { text: t("commit.update") }),
                    h("span.d-muted.d-small", { text: t("commit.updateNote") }),
                ]),
                preview,
            ]);
        }

        /* ── Evidence and metrics ── */
        function table(rows: Kid[][], heads: string[]): HTMLElement {
            return h("div.dv-tablebox", null, [
                h("table.d-table", null, [
                    h("thead", null, [
                        h(
                            "tr",
                            null,
                            heads.map(x => h("th", { text: x }))
                        ),
                    ]),
                    h(
                        "tbody",
                        null,
                        rows.map(r =>
                            h(
                                "tr",
                                null,
                                r.map(c => h("td", null, [c]))
                            )
                        )
                    ),
                ]),
            ]);
        }
        function evidenceScreen(): HTMLElement {
            return h("div.dv-screen.dv-ring", { "data-part": "evidence" }, [
                h("div.dv-headrow", null, [
                    title(t("evidence.title"), t("evidence.accent")),
                    h("div.dv-acts", null, [
                        btn(t("evidence.add"), soon("evidence.addNote"), {
                            primary: true,
                            icon: "plus",
                            k: "add",
                        }),
                        btn(t("evidence.logConversation"), soon("evidence.logNote"), {
                            icon: "message-square",
                            k: "log",
                        }),
                        btn(
                            t("evidence.enterNumbers"),
                            function () {
                                go("metrics");
                            },
                            { icon: "hash", k: "numbers" }
                        ),
                        btn(t("evidence.importCsv"), soon("metrics.importNote"), {
                            icon: "upload",
                            k: "csv",
                        }),
                    ]),
                ]),
                h("p.d-muted.d-small", { text: t("evidence.sub", { count: EVIDENCE.length }) }),
                h("div.dv-split", null, [
                    h(
                        "div.dv-list.d-list",
                        null,
                        EVIDENCE.map((e, i) =>
                            h("div.dv-ev", null, [
                                h("span.dv-kind", null, [tag(t("kinds." + e.kind))]),
                                h("span.dv-rowtext", null, [
                                    h("b.d-trunc.dv-title", {
                                        text: t("data.evidence.e" + String(i) + ".title"),
                                    }),
                                    h("span.d-small.d-muted.d-trunc", {
                                        text: t("data.evidence.e" + String(i) + ".body"),
                                    }),
                                    h("span.d-row.d-small.d-muted.dv-meta", null, [
                                        h("span.d-trunc", {
                                            text: t("evidence.source", {
                                                source: sourceOf(e.source),
                                            }),
                                        }),
                                        h("span.d-mono", { text: t("data.dates." + e.date) }),
                                        h("span.d-row", {
                                            html:
                                                LSIcon(e.shared ? "users" : "lock", 11) +
                                                "<span>" +
                                                esc(
                                                    t(
                                                        e.shared
                                                            ? "evidence.shared"
                                                            : "evidence.private"
                                                    )
                                                ) +
                                                "</span>",
                                        }),
                                    ]),
                                ]),
                            ])
                        )
                    ),
                    h("div.d-col", { style: "gap:5px" }, [
                        h("div.d-row", null, [
                            h("span.d-label.d-grow", { text: t("evidence.metrics") }),
                            h("span.d-muted.d-mono", { text: t("data.dates.week") }),
                        ]),
                        table(
                            NUMBERS.slice(0, 3).map(r => [
                                metricName(r.metric),
                                h("b", { text: r.value }),
                                t("data.sources." + r.source),
                            ]),
                            [
                                t("metrics.table.metric"),
                                t("metrics.table.value"),
                                t("metrics.table.source"),
                            ]
                        ),
                    ]),
                ]),
            ]);
        }
        function metricsScreen(): HTMLElement {
            const conflicted = st.keep == null;
            const rows = NUMBERS.filter((_, i) => conflicted || i < 3 || i - 3 === st.keep).map(
                (r, i): Kid[] => [
                    metricName(r.metric),
                    h("b", { text: r.value }),
                    t("data.dates." + r.period),
                    t("data.sources." + r.source),
                    i > 2 && conflicted
                        ? tag(t("basis.conflict"), "conflict")
                        : r.note
                          ? t("data.metrics." + r.metric + "Note")
                          : "",
                ]
            );
            const keptRow = st.keep == null ? undefined : NUMBERS[3 + st.keep];
            const a = NUMBERS[3];
            const b = NUMBERS[4];
            return h("div.dv-screen", null, [
                h("div.dv-headrow", null, [
                    title(t("metrics.title"), t("metrics.accent")),
                    h("div.dv-acts", null, [
                        btn(t("metrics.importCsv"), soon("metrics.importNote"), {
                            icon: "upload",
                            k: "csv",
                        }),
                        btn(t("metrics.recordNumber"), soon("metrics.recordNote"), {
                            primary: true,
                            icon: "plus",
                            k: "record",
                        }),
                    ]),
                ]),
                h("p.d-muted.d-small", {
                    text: t("metrics.sub", { metrics: METRICS, numbers: rows.length }),
                }),
                conflicted || !keptRow
                    ? h("div.dv-conflict", null, [
                          h("span.dv-mark.dv-mark--warn", {
                              html:
                                  LSIcon("triangle-alert", 12) +
                                  "<span>" +
                                  esc(t("week.conflictKicker")) +
                                  "</span>",
                          }),
                          h("b", { text: conflictText() }),
                          h("span.d-small", { text: t("metrics.conflictReason") }),
                          h("div.d-row", null, [
                              a
                                  ? btn(
                                        t("metrics.keep", {
                                            value: a.value,
                                            source: t("data.sources." + a.source),
                                        }),
                                        function () {
                                            st.keep = 0;
                                            paint();
                                        },
                                        { k: "k0" }
                                    )
                                  : null,
                              b
                                  ? btn(
                                        t("metrics.keep", {
                                            value: b.value,
                                            source: t("data.sources." + b.source),
                                        }),
                                        function () {
                                            st.keep = 1;
                                            paint();
                                        },
                                        { k: "k1" }
                                    )
                                  : null,
                          ]),
                      ])
                    : h("div.d-row", null, [
                          h("span.d-small.d-muted.d-grow", {
                              text: t("metrics.kept", {
                                  value: keptRow.value,
                                  name: metricName("users"),
                              }),
                          }),
                          btn(
                              t("metrics.undo"),
                              function () {
                                  st.keep = null;
                                  paint();
                              },
                              { ghost: true, icon: "undo-2", k: "k" + String(st.keep) }
                          ),
                      ]),
                table(rows, [
                    t("metrics.table.metric"),
                    t("metrics.table.value"),
                    t("metrics.table.period"),
                    t("metrics.table.source"),
                    t("metrics.table.note"),
                ]),
            ]);
        }

        const SCREENS: Record<TabKey, () => HTMLElement> = {
            week: weekScreen,
            agenda: agendaScreen,
            commit: commitScreen,
            evidence: evidenceScreen,
            metrics: metricsScreen,
        };
        function paint(): void {
            paintSteps();
            tabBtns.forEach((b, i) => {
                const on = TABS[i] === st.tab;
                b.setAttribute("aria-selected", on ? "true" : "false");
                b.tabIndex = on ? 0 : -1;
                if (on) main.setAttribute("aria-labelledby", b.id);
            });
            redraw(main, [SCREENS[st.tab]()]);
            st.fresh = -1;
            D.focus(root, PARTS[st.step]);
        }

        /* ── What the controls do ── */
        function go(tab: TabKey): void {
            st.tab = tab;
            paint();
        }
        function answer(i: number, status: Answer): void {
            const topic = st.topics[i];
            if (!topic) return;
            topic.status = status;
            if (status !== "kept") topic.decided = false;
            if (!kept().length) st.agenda = "draft";
            paint();
        }
        function checkIn(c: Commitment, status: Status): void {
            c.status = status;
            paint();
        }
        /** Vantage drafts the week: the three topics arrive one after another, once. */
        function draft(): void {
            tl.cancel();
            const step = st.step;
            st = week(1);
            st.step = step;
            st.shown = 0;
            paint();
            for (let n = 1; n <= 3; n++)
                tl.at(200 + n * 380, function () {
                    st.shown = n;
                    st.fresh = n - 1;
                    paint();
                });
        }

        function setStep(i: number, o?: StepOptions): void {
            tl.cancel();
            const instant = !!o?.instant;
            st = week(i);
            if (i === 2 && !instant) {
                // The agenda is a draft for a moment, then it is marked ready.
                st.agenda = "draft";
                tl.at(700, function () {
                    st.agenda = "ready";
                    paint();
                });
            }
            if (i === 1 && !instant) draft();
            else paint();
        }

        paint();
        return {
            setStep: setStep,
            destroy: function () {
                tl.cancel();
            },
        };
    },
};

export default sample;
