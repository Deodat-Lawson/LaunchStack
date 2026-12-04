/*
 * Investor relations sample: find the venture funds raising now from their
 * Form D filings, draft an intro that sticks to the filing, save the list,
 * start the pitch. Steps match the Investor relations journey:
 * 0 focus · 1 funds · 2 intro · 3 save · 4 starters.
 * Every fund and person here is invented.
 *
 * As in the app: the search reads live SEC Form D filings (here, a fixed
 * list); Draft intro puts a request in Chat, which writes from the filing and
 * your sources and is told not to invent the fund's thesis; Save list as a
 * source opens Add a source with the list pasted in.
 *
 * Words come from src/messages/<locale>/samples/investors.json through opts.t.
 * What the filing itself says (fund names, people and their titles, the
 * office's city and state) stays here, as the app shows it; so do the state
 * names in the picker, which the app lists in English in every language.
 * Dates and amounts are formatted the way the app formats them.
 */
import { LSIcon } from "./icons";
import { D, R, type Sample, type StepOptions } from "./runtime";

const h = R.h;
const esc = R.esc;
const toast = R.toast;

interface Fund {
    id: string;
    name: string;
    /** As the filing's business address gives it. */
    location: string;
    state: string;
    target: number;
    sold: number;
    filed: string;
    spv?: boolean;
    /** Names and titles as they appear on the filing. */
    people: [string, string][];
}
type Screen = "find" | "pitch";
type Busy = "search" | "intro" | "save" | null;

D.css(
    "investors",
    [
        ".di-main{flex:1;min-width:0;display:flex;flex-direction:column;position:relative}",
        ".di-left{flex:1;min-width:0;display:flex;flex-direction:column;gap:10px;padding:12px 14px 16px}",
        ".di-nav{align-self:flex-start}",
        ".di-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px}",
        ".di-title{font-size:16px;line-height:1.25;font-weight:600;letter-spacing:-0.01em;color:var(--ink)}",
        ".di-panel{border:1px solid var(--line);border-radius:var(--r-md);background:var(--panel);min-width:0}",
        /* filter bar */
        ".di-filter{display:flex;flex-direction:column;gap:7px;padding:6px;margin:-2px -6px}",
        ".di-frow{display:flex;flex-wrap:wrap;align-items:center;gap:7px 8px}",
        ".di-search{position:relative;flex:1 1 150px;min-width:0}",
        ".di-search svg{position:absolute;left:9px;top:50%;margin-top:-6.5px;color:var(--ink-4);pointer-events:none}",
        ".di-search .d-input{padding-left:28px}",
        ".di-select{width:128px;flex-shrink:0;padding-right:4px}",
        ".di-within{display:flex;align-items:center;gap:8px;min-width:0}",
        ".di-within>span{font-size:12px;color:var(--ink-3);white-space:nowrap}",
        ".di-within .di-select{width:140px}",
        ".di-go{padding:5px 10px}",
        ".di-spv{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--ink-3);cursor:pointer;min-width:0}",
        ".di-note{font-size:11.5px;color:var(--ink-3);margin-left:auto;white-space:nowrap}",
        /* results */
        ".di-bar{display:flex;align-items:center;gap:8px;min-width:0;min-height:28px}",
        ".di-sum{flex:1;min-width:0;font-family:var(--font-mono);font-size:11px;color:var(--ink-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
        ".di-save{display:inline-flex;flex-shrink:0;max-width:100%}",
        ".di-saved{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:4px 10px;border-radius:var(--r-full);background:var(--ok-soft);color:var(--ok-ink);font-size:12px;font-weight:500;white-space:nowrap}",
        ".di-saved span{overflow:hidden;text-overflow:ellipsis}",
        ".di-results{flex:1;gap:8px}",
        /* a floor in a short window, the rest of the pane in a tall one */
        ".di-grid{flex:1 1 292px;min-height:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;align-content:start;overflow:auto}",
        ".di-card{display:flex;flex-direction:column;gap:2px;padding:9px 12px 10px}",
        ".di-card__top{display:flex;align-items:baseline;gap:8px;min-width:0}",
        ".di-card__top b{font-size:13px;font-weight:600;color:var(--ink);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
        ".di-filed{margin-left:auto;font-family:var(--font-mono);font-size:10.5px;color:var(--ink-3);white-space:nowrap}",
        ".di-raise{font-size:12px;color:var(--ink-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
        ".di-raise b{font-weight:500;color:var(--ink-2)}",
        ".di-people{font-size:12px;color:var(--ink-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
        ".di-people b{font-weight:500;color:var(--ink)}",
        ".di-acts{display:flex;flex-wrap:wrap;align-items:center;gap:2px 4px;margin-top:6px}",
        ".di-acts .d-btn{padding:4px 9px}",
        ".di-acts .d-btn--ghost{padding:4px 7px}",
        ".di-acts .d-btn--ghost svg:last-child{color:var(--ink-4)}",
        ".di-skel{display:flex;flex-direction:column;gap:10px;padding:13px 12px;min-height:104px}",
        ".di-empty{grid-column:1/-1;padding:28px 16px;text-align:center;color:var(--ink-3);border:1px dashed var(--line);border-radius:var(--r-md)}",
        ".di-empty>p+p{margin-top:4px}",
        /* the draft, a side panel over the list */
        ".di-scrim{position:absolute;inset:0;background:var(--bg);opacity:.62;z-index:3}",
        ".di-sheet{display:flex;flex-direction:column;gap:9px;padding:11px 12px 12px;background:var(--panel);border:1px solid var(--line);box-shadow:var(--shadow-3)}",
        /* written this specifically because the kit makes a focused part position:relative */
        ".d-root .di-main>.di-sheet[data-part]{position:absolute;top:8px;right:8px;bottom:8px;width:min(396px,calc(100% - 16px));z-index:4;border-radius:var(--r-md)}",
        ".di-sheet__head{display:flex;align-items:center;gap:8px;min-width:0}",
        ".di-sheet__head>span:first-child{color:var(--accent)}",
        ".di-x{display:inline-flex;padding:4px;border-radius:var(--r-sm);color:var(--ink-3)}",
        ".di-x:hover{background:var(--panel-2);color:var(--ink)}",
        ".di-mail{flex:1;min-height:96px;overflow:auto;padding:9px 12px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--bg-2);font-size:12.5px;line-height:1.5;color:var(--ink);display:flex;flex-direction:column;gap:6px}",
        ".di-mail .d-chip{padding:0 7px;font-size:11px;vertical-align:1px}",
        ".di-sheet mark{background:var(--accent-soft);color:var(--accent-ink);border-radius:3px;padding:0 3px}",
        ".di-mail .di-subj{font-weight:600}",
        ".di-mail .di-yours{border-left:2px solid var(--accent);padding-left:8px}",
        ".di-busy{display:flex;flex-direction:column;gap:11px;padding-top:14px}",
        ".di-srcs{font-size:11.5px;color:var(--ink-3)}",
        ".di-guess{display:flex;flex-direction:column;gap:5px;padding:7px 10px 8px;border-radius:var(--r-sm);background:var(--warn-soft);color:var(--warn-ink);font-size:12px}",
        ".di-guess .d-row{gap:6px}",
        /* pitch starters */
        ".di-starters{flex:1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-rows:1fr;gap:10px;padding:6px;margin:-2px -6px}",
        ".di-starter{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:12px 14px}",
        ".di-starter h4{margin:0;font-size:13.5px;font-weight:600;color:var(--ink)}",
        ".di-starter p{font-size:12.5px;color:var(--ink-3);margin-top:2px}",
        ".di-starter .d-btn{margin-top:auto}",
        ".di-starter .d-btn svg{color:var(--accent)}",
        "@container demo (max-width:760px){.di-role,.di-filedw{display:none}}",
        "@container demo (max-width:640px){.di-grid{grid-template-columns:minmax(0,1fr)}}",
        "@container demo (max-width:560px){",
        ".di-left{padding:10px 12px 14px}",
        ".di-main.has-intro .di-left,.di-scrim{display:none}",
        ".d-root .di-main>.di-sheet[data-part]{position:static;width:auto;margin:10px 12px 14px}",
        ".di-sheet{box-shadow:none}",
        ".di-mail{max-height:300px}",
        ".di-grid{grid-template-columns:minmax(0,1fr);flex-basis:372px}",
        ".di-search{flex-basis:100%}",
        ".di-select{flex:1 1 120px}",
        ".di-within .di-select{flex:0 0 140px}",
        ".di-note{margin-left:0;white-space:normal}",
        ".di-bar{flex-wrap:wrap}",
        ".di-sum{flex-basis:100%}",
        ".di-starters{grid-template-columns:minmax(0,1fr);grid-auto-rows:auto}",
        ".di-starter{flex-direction:row;align-items:center}",
        ".di-starter>div{flex:1;min-width:0}",
        ".di-starter .d-btn{margin-top:0}",
        "}",
    ].join("")
);

/* ── Sample data. "Today" is fixed so the Filed within control always filters the same way. ── */
const TODAY = Date.UTC(2026, 10, 24);
const FUNDS: Fund[] = [
    {
        id: "northbank",
        name: "Northbank Climate Fund II, L.P.",
        location: "Portland, OR",
        state: "Oregon",
        target: 60e6,
        sold: 22e6,
        filed: "2026-11-12",
        people: [
            ["Mara Ellison", "Executive Officer"],
            ["Theo Varga", "Director"],
        ],
    },
    {
        id: "saltwick",
        name: "Saltwick Climate Partners I, L.P.",
        location: "Boston, MA",
        state: "Massachusetts",
        target: 150e6,
        sold: 0,
        filed: "2026-11-03",
        people: [
            ["Ines Calloway", "Executive Officer"],
            ["Bram Okonjo", "Promoter"],
        ],
    },
    {
        id: "fernhollow",
        name: "Fernhollow Climate Ventures III, L.P.",
        location: "San Francisco, CA",
        state: "California",
        target: 225e6,
        sold: 140e6,
        filed: "2026-10-21",
        people: [
            ["Dalia Whitlock", "Executive Officer"],
            ["Corin Achebe", "Director"],
        ],
    },
    {
        id: "tallowgate",
        name: "Tallowgate Climate Fund, L.P.",
        location: "Denver, CO",
        state: "Colorado",
        target: 40e6,
        sold: 9.5e6,
        filed: "2026-10-06",
        people: [
            ["Wren Halvorsen", "Executive Officer"],
            ["Odessa Park", "Director"],
        ],
    },
    {
        id: "quillbrook",
        name: "Quillbrook Climate Opportunity Fund I, L.P.",
        location: "New York, NY",
        state: "New York",
        target: 500e6,
        sold: 310e6,
        filed: "2026-09-18",
        people: [
            ["Anselm Brightwater", "Executive Officer"],
            ["Priya Dossou", "Director"],
        ],
    },
    {
        id: "brackenmoor",
        name: "Brackenmoor Climate Seed Fund II, L.P.",
        location: "Seattle, WA",
        state: "Washington",
        target: 25e6,
        sold: 11e6,
        filed: "2026-09-02",
        people: [
            ["Lucian Marsh", "Executive Officer"],
            ["Hattie Oyelaran", "Promoter"],
        ],
    },
    {
        id: "lanternreach",
        name: "Lanternreach Climate Growth Fund, L.P.",
        location: "Austin, TX",
        state: "Texas",
        target: 300e6,
        sold: 75e6,
        filed: "2026-07-14",
        people: [
            ["Rosalind Teague", "Executive Officer"],
            ["Emeka Sorensen", "Director"],
        ],
    },
    {
        id: "wrenfield",
        name: "Wrenfield Climate Resilience Fund IV, L.P.",
        location: "Chicago, IL",
        state: "Illinois",
        target: 120e6,
        sold: 96e6,
        filed: "2026-02-10",
        people: [
            ["Jonas Holt", "Executive Officer"],
            ["Camille Underhill", "Director"],
        ],
    },
    {
        id: "heliomere",
        name: "Heliomere Climate SPV I, LLC",
        location: "Wilmington, DE",
        state: "Delaware",
        target: 4.2e6,
        sold: 4.2e6,
        filed: "2026-11-17",
        spv: true,
        people: [
            ["Garrick Solano", "Executive Officer"],
            ["Nell Abara", "Promoter"],
        ],
    },
    {
        id: "marlowick",
        name: "Marlowick Climate Co-Invest 3, LLC",
        location: "Oakland, CA",
        state: "California",
        target: 1.8e6,
        sold: 1.1e6,
        filed: "2026-10-29",
        spv: true,
        people: [
            ["Tobias Wray", "Executive Officer"],
            ["Signe Aldana", "Director"],
        ],
    },
];
/** Filed within: days, and how many filings fall in that window. */
const WITHIN: [number, number][] = [
    [30, 61],
    [90, 214],
    [180, 437],
    [365, 902],
];
const STATES = FUNDS.map(f => f.state)
    .filter((s, i, all) => all.indexOf(s) === i)
    .sort();
/** Pitch starters, as the app lists them (catalogue starters.<id>). */
const STARTERS = ["onePager", "deck", "hardQuestions", "metrics", "update", "dataRoom"];
/** Sources the intro cites: files in the workspace, named as they are. */
const CITED = ["Investor one-pager.md", "Traction summary.md"];
const FOUNDER = "Jordan Reyes";
const COMPANY = "Acme";
/** The focus the sample opens with: words matched against the funds' names, which are filed in English. */
const SAMPLE_FOCUS = "climate";
/** The heading the app gives the saved list (fundsMarkdown), with today's date. */
const LIST_TITLE = "Venture funds raising — 2026-11-24";
const SCREENS: Screen[] = ["find", "pitch"];
const PARTS = ["focus", "funds", "intro", "save", "starters"];

/** $500M, $9.5M, $750K: how the app writes a fund size (formatUsd). */
function usd(n: number): string {
    const trim = (x: number): string =>
        x >= 100 ? String(Math.round(x)) : String(Math.round(x * 10 + 1e-9) / 10);
    return n >= 1e9
        ? "$" + trim(n / 1e9) + "B"
        : n >= 1e6
          ? "$" + trim(n / 1e6) + "M"
          : n >= 1e3
            ? "$" + trim(n / 1e3) + "K"
            : "$" + String(Math.round(n));
}
function daysAgo(f: Fund): number {
    const [y, m, d] = f.filed.split("-").map(Number);
    return (TODAY - Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1)) / 864e5;
}
function shortName(f: Fund): string {
    return f.name.replace(/,?\s+(L\.P\.|LLC)$/, "");
}
function icon(name: string, label?: string, size = 13): string {
    return LSIcon(name, size) + (label ? "<span>" + esc(label) + "</span>" : "");
}

const sample: Sample = {
    steps: 5,
    mount: function (root, opts) {
        const t = opts.t;
        const still = opts.reduced;
        const tl = D.timeline();
        const day = new Intl.DateTimeFormat(opts.locale, {
            month: "short",
            day: "numeric",
            year: "numeric",
            timeZone: "UTC",
        });
        const st: {
            step: number;
            screen: Screen;
            q: string;
            state: string;
            within: number;
            spvs: boolean;
            sort: "newest" | "largest";
            saved: boolean;
            /** The fund whose intro is open. */
            intro: string | null;
            /** What the visitor adds about the fund. */
            known: string;
            busy: Busy;
            fresh: "funds" | "intro" | "save" | null;
        } = {
            step: 1,
            screen: "find",
            q: "",
            state: "",
            within: 90,
            spvs: false,
            sort: "newest",
            saved: false,
            intro: null,
            known: "",
            busy: null,
            fresh: null,
        };
        let refocus: string | null = null;
        // The screens are switched from the tool's own nav inside the sample, as in the app.
        const frame = D.frame(root, { icon: "hand-coins", title: t("app.title") });
        const main = h("div.di-main");
        frame.body.appendChild(main);

        function filed(f: Fund): string {
            return day.format(new Date(f.filed + "T00:00:00Z"));
        }
        /** The card's line, as the app writes it. */
        function raise(f: Fund): string {
            return f.sold > 0
                ? t("raise.raisingClosed", { target: usd(f.target), sold: usd(f.sold) })
                : t("raise.raisingNothing", { target: usd(f.target) });
        }
        /** A sentence with values marked: the sentence is formatted with markers and split on them. */
        function marked(key: string, values: Record<string, string>): (Node | string)[] {
            const names = Object.keys(values);
            const marks: Record<string, string> = {};
            names.forEach((n, i) => {
                marks[n] = "\u0001" + String(i) + "\u0002";
            });
            const out: (Node | string)[] = [];
            for (const piece of t(key, marks).split(/(\u0001\d+\u0002)/)) {
                const m = /^\u0001(\d+)\u0002$/.exec(piece);
                const name = m ? names[Number(m[1])] : undefined;
                if (name != null) out.push(h("mark", { text: values[name] ?? "" }));
                else if (piece) out.push(piece);
            }
            return out;
        }

        function reset(): void {
            st.screen = "find";
            st.q = SAMPLE_FOCUS;
            st.state = "";
            st.within = 90;
            st.spvs = false;
            st.sort = "newest";
            st.saved = false;
            st.intro = null;
            st.known = "";
            st.busy = null;
            st.fresh = null;
        }

        function shown(): Fund[] {
            const words = st.q.toLowerCase().split(/\s+/).filter(Boolean);
            const list = FUNDS.filter(f => {
                const name = f.name.toLowerCase();
                return (
                    (st.spvs || !f.spv) &&
                    daysAgo(f) <= st.within &&
                    (!st.state || f.state === st.state) &&
                    words.every(w => name.includes(w))
                );
            });
            return list.sort((a, b) => {
                const newer = b.filed < a.filed ? -1 : b.filed > a.filed ? 1 : 0;
                return st.sort === "largest"
                    ? Math.max(b.target, b.sold) - Math.max(a.target, a.sold) || newer
                    : newer;
            });
        }
        /** The line over the results, in the app's parts. */
        function summary(n: number): string {
            const w = WITHIN.find(x => x[0] === st.within);
            const hidden = st.spvs ? 0 : FUNDS.filter(f => f.spv && daysAgo(f) <= st.within).length;
            const parts = [t("summary.funds", { count: n })];
            if (w && w[1] > n) parts.push(t("summary.filings", { count: w[1] }));
            if (hidden) parts.push(t("summary.hidden", { count: hidden }));
            return parts.join(" · ");
        }

        /* ── Moves ── */
        /** Take the entrance classes off once they have played, so the finished
            screen never depends on an animation clock still running. */
        function settle(): void {
            root.querySelectorAll<HTMLElement>(".d-fade").forEach(el => {
                el.classList.remove("d-fade");
                el.style.animationDelay = "";
            });
        }
        function play(ms: number, busy: Busy, done: () => void): void {
            tl.cancel();
            if (still) {
                st.busy = null;
                done();
                st.fresh = null;
                paint();
                return;
            }
            st.busy = busy;
            paint();
            tl.at(ms, function () {
                st.busy = null;
                done();
                paint();
                st.fresh = null;
                tl.at(800, settle);
            });
        }
        function go(screen: Screen): void {
            tl.cancel();
            st.busy = null;
            st.intro = null;
            st.screen = screen;
            paint();
        }
        function search(): void {
            st.screen = "find";
            st.intro = null;
            play(650, "search", function () {
                st.fresh = "funds";
            });
        }
        function refilter(): void {
            tl.cancel();
            st.busy = null;
            st.saved = false;
            paint();
        }
        function draftIntro(id: string, byHand: boolean): void {
            st.screen = "find";
            st.intro = id;
            st.known = "";
            if (byHand) refocus = "close";
            play(700, "intro", function () {
                st.fresh = "intro";
            });
        }
        function closeIntro(): void {
            tl.cancel();
            st.busy = null;
            refocus = "intro-" + (st.intro ?? "");
            st.intro = null;
            paint();
        }
        /** In the app this opens Add a source with the list pasted in; the sample shows where it ends up. */
        function save(byHand: boolean): void {
            st.screen = "find";
            st.intro = null;
            st.saved = false;
            if (byHand) toast(t("save.note"));
            play(byHand ? 300 : 550, "save", function () {
                st.saved = true;
                st.fresh = "save";
            });
        }

        /* ── Screens ── */
        function nav(): HTMLElement {
            return h(
                "div.d-seg.di-nav",
                { role: "group", "aria-label": t("app.screens") },
                SCREENS.map((s, i) =>
                    h("button", {
                        type: "button",
                        "data-k": "nav-" + String(i),
                        "aria-pressed": st.screen === s ? "true" : "false",
                        text: s === "find" ? t("find.title") : t("pitch.title"),
                        onclick: function () {
                            go(s);
                        },
                    })
                )
            );
        }
        function skeleton(widths: number[]): HTMLElement[] {
            return widths.map(w => h("div.d-skel", { style: "width:" + String(w) + "%" }));
        }

        function card(f: Fund, i: number, fresh: boolean): HTMLElement {
            const when = t("filed", { date: "\u0001" }).split("\u0001");
            return h(
                "article.di-panel.di-card" + (fresh ? ".d-fade" : ""),
                {
                    "data-fund": f.id,
                    style: fresh ? "animation-delay:" + String(i * 60) + "ms" : null,
                },
                [
                    h("div.di-card__top", null, [
                        h("b", { text: f.name, title: f.name }),
                        h("span.di-filed", { title: t("filed", { date: filed(f) }) }, [
                            h("span.di-filedw", { text: when[0] ?? "" }),
                            filed(f),
                            h("span.di-filedw", { text: when[1] ?? "" }),
                        ]),
                    ]),
                    h("div.di-raise", { title: f.location + " · " + raise(f) }, [
                        f.location + " · ",
                        h("b", { text: raise(f) }),
                    ]),
                    h(
                        "div.di-people",
                        { title: f.people.map(p => p[0] + " — " + p[1]).join(", ") },
                        f.people.reduce<(Node | string)[]>((out, p, n) => {
                            if (n) out.push(", ");
                            out.push(
                                h("b", { text: p[0] }),
                                h("span.di-role", { text: " — " + p[1] })
                            );
                            return out;
                        }, [])
                    ),
                    h("div.di-acts", null, [
                        h("button.d-btn.d-btn--primary", {
                            type: "button",
                            "data-k": "intro-" + f.id,
                            html: icon("sparkles", t("card.draftIntro")),
                            "aria-label": t("card.draftIntroAria", { fund: f.name }),
                            onclick: function () {
                                draftIntro(f.id, true);
                            },
                        }),
                        h("button.d-btn.d-btn--ghost", {
                            type: "button",
                            "data-k": "filing-" + f.id,
                            html:
                                icon("file-text", t("card.filing")) + LSIcon("arrow-up-right", 11),
                            onclick: function () {
                                toast(t("card.filingNote"));
                            },
                        }),
                        h("button.d-btn.d-btn--ghost", {
                            type: "button",
                            "data-k": "site-" + f.id,
                            html: icon("globe", t("card.website")) + LSIcon("arrow-up-right", 11),
                            onclick: function () {
                                toast(t("card.websiteNote"));
                            },
                        }),
                    ]),
                ]
            );
        }

        function find(left: HTMLElement): void {
            const searching = st.busy === "search";
            const results = h("div.d-col.di-results");
            left.appendChild(
                h("div.di-head", null, [
                    h("h3.di-title", { text: t("find.title") }),
                    h("span.d-muted.d-small", {
                        text: searching ? t("find.searching") : t("find.sub"),
                    }),
                ])
            );
            left.appendChild(
                h("div.di-filter", { "data-part": "focus" }, [
                    h("div.di-frow", null, [
                        h("div.di-search", { html: LSIcon("search", 13) }, [
                            // Typing filters the list in place, so the field keeps its caret.
                            h("input.d-input", {
                                type: "text",
                                "data-k": "q",
                                value: st.q,
                                placeholder: t("find.focusPlaceholder"),
                                "aria-label": t("find.focusLabel"),
                                oninput: function (e: Event) {
                                    tl.cancel();
                                    st.busy = null;
                                    st.q = (e.target as HTMLInputElement).value;
                                    st.saved = false;
                                    fill(results);
                                    D.focus(root, PARTS[st.step]);
                                },
                                onkeydown: function (e: Event) {
                                    if ((e as KeyboardEvent).key === "Enter") search();
                                },
                            }),
                        ]),
                        h(
                            "select.d-input.di-select",
                            {
                                "data-k": "state",
                                "aria-label": t("find.stateLabel"),
                                title: t("find.stateLabel"),
                                onchange: function (e: Event) {
                                    st.state = (e.target as HTMLSelectElement).value;
                                    refilter();
                                },
                            },
                            [
                                h("option", {
                                    value: "",
                                    text: t("find.anywhere"),
                                    selected: !st.state,
                                }),
                                ...STATES.map(s =>
                                    h("option", { value: s, text: s, selected: st.state === s })
                                ),
                            ]
                        ),
                        h("label.di-within", null, [
                            h("span", { text: t("find.withinLabel") }),
                            h(
                                "select.d-input.di-select",
                                {
                                    "data-k": "within",
                                    onchange: function (e: Event) {
                                        st.within = Number((e.target as HTMLSelectElement).value);
                                        refilter();
                                    },
                                },
                                WITHIN.map(w =>
                                    h("option", {
                                        value: String(w[0]),
                                        text: t("within.d" + String(w[0])),
                                        selected: st.within === w[0],
                                    })
                                )
                            ),
                        ]),
                        h("button.d-btn.di-go", {
                            type: "button",
                            "data-k": "search",
                            html: icon("search", t("find.search")),
                            onclick: search,
                        }),
                    ]),
                    h("div.di-frow", null, [
                        h("label.di-spv", null, [
                            h("input.d-check", {
                                type: "checkbox",
                                "data-k": "spvs",
                                checked: st.spvs,
                                onchange: function (e: Event) {
                                    st.spvs = (e.target as HTMLInputElement).checked;
                                    refilter();
                                },
                            }),
                            t("find.spvs"),
                        ]),
                        h("span.di-note", { text: t("find.sourceNote") }),
                    ]),
                ])
            );
            left.appendChild(results);
            fill(results);
        }

        /** The toolbar and the cards: everything that depends on the filters. */
        function fill(results: HTMLElement): void {
            const list = shown();
            const searching = st.busy === "search";
            results.textContent = "";
            results.appendChild(
                h("div.di-bar", null, [
                    h("span.di-sum", {
                        "aria-live": "polite",
                        text: searching ? "" : summary(list.length),
                        title: summary(list.length),
                    }),
                    h(
                        "div.d-seg",
                        { role: "group", "aria-label": t("results.sortLabel") },
                        (["newest", "largest"] as const).map(s =>
                            h("button", {
                                type: "button",
                                "data-k": "sort-" + s,
                                "aria-pressed": st.sort === s ? "true" : "false",
                                text: t("results." + s),
                                onclick: function () {
                                    st.sort = s;
                                    paint();
                                },
                            })
                        )
                    ),
                    h("span.di-save", { "data-part": "save", "aria-live": "polite" }, [
                        st.saved
                            ? h("button.di-saved" + (st.fresh === "save" ? ".d-fade" : ""), {
                                  type: "button",
                                  "data-k": "save",
                                  title: t("save.open"),
                                  html: icon("check", t("save.saved", { title: LIST_TITLE })),
                                  onclick: function () {
                                      opts.go?.("knowledge");
                                  },
                              })
                            : h("button.d-btn", {
                                  type: "button",
                                  "data-k": "save",
                                  disabled: st.busy === "save" || !list.length,
                                  html: icon("file-text", t("save.save")),
                                  onclick: function () {
                                      save(true);
                                  },
                              }),
                    ]),
                ])
            );
            const grid = h("div.di-grid", {
                "data-part": "funds",
                "aria-live": "polite",
                "aria-busy": searching ? "true" : "false",
                tabindex: "0",
                role: "group",
                "aria-label": t("results.label"),
            });
            if (searching)
                [0, 1, 2, 3, 4, 5].forEach(i => {
                    grid.appendChild(
                        h(
                            "div.di-panel.di-skel",
                            null,
                            skeleton([58 - (i % 3) * 8, 74 - (i % 2) * 12, 66, 40])
                        )
                    );
                });
            else if (!list.length)
                grid.appendChild(
                    h("div.di-empty", null, [
                        h("p", { text: t("results.empty") }),
                        h("p.d-small", { text: t("results.sampleOnly") }),
                    ])
                );
            else
                list.forEach((f, i) => {
                    grid.appendChild(card(f, i, st.fresh === "funds"));
                });
            results.appendChild(grid);
        }

        /** The draft Chat writes: what the filing says is marked; the rest cites the workspace's sources. */
        function sheet(): HTMLElement {
            const f = FUNDS.find(x => x.id === st.intro) ?? FUNDS[0];
            if (!f) return h("aside");
            const fund = f;
            const to = fund.people[0]?.[0] ?? "";
            const first = to.split(" ")[0] ?? to;
            const drafting = st.busy === "intro";
            const raising =
                fund.sold > 0
                    ? t("intro.raiseClosed", { target: usd(fund.target), sold: usd(fund.sold) })
                    : t("intro.raiseNothing", { target: usd(fund.target) });
            let mail: HTMLElement;
            if (drafting)
                mail = h(
                    "div.di-mail.di-busy",
                    { "aria-busy": "true" },
                    skeleton([46, 0, 92, 78, 0, 95, 88, 61, 0, 70])
                );
            else
                mail = h(
                    "div.di-mail" + (st.fresh === "intro" ? ".d-fade" : ""),
                    { tabindex: "0", role: "group", "aria-label": t("intro.mailAria") },
                    [
                        h("p.di-subj", { text: t("intro.subject", { company: COMPANY }) }),
                        h("p", { text: t("intro.greeting", { name: first }) }),
                        h(
                            "p",
                            null,
                            marked("intro.filing", {
                                fund: shortName(fund),
                                date: filed(fund),
                                raise: raising,
                            })
                        ),
                        h("p", null, [
                            t("intro.about", { company: COMPANY }) + " ",
                            ...CITED.flatMap(c => [
                                h("span.d-chip", { html: icon("file-text", c, 11) }),
                                " ",
                            ]),
                        ]),
                        st.known ? h("p.di-yours", { text: st.known }) : null,
                        h("p", null, [
                            t("intro.ask"),
                            h("br"),
                            t("intro.sign", { name: FOUNDER, company: COMPANY }),
                        ]),
                    ]
                );
            function add(): void {
                const input = root.querySelector<HTMLInputElement>(".di-guess input");
                const text = input ? input.value.trim() : "";
                if (!text) return;
                st.known = text;
                paint();
            }
            const word = t("intro.markWord");
            return h(
                "aside.di-sheet",
                {
                    "data-part": "intro",
                    "aria-label": t("card.draftIntroAria", { fund: fund.name }),
                    onkeydown: function (e: Event) {
                        if ((e as KeyboardEvent).key === "Escape") closeIntro();
                    },
                },
                [
                    h("div.di-sheet__head", null, [
                        h("span", { html: LSIcon("sparkles", 14) }),
                        h("div.d-grow", null, [
                            h("div.d-h", { text: t("card.draftIntro") }),
                            h("div.d-muted.d-small.d-trunc", {
                                text: t("intro.to", { name: to, fund: fund.name }),
                                title: fund.name,
                            }),
                        ]),
                        h("button.di-x", {
                            type: "button",
                            "data-k": "close",
                            "aria-label": t("intro.close"),
                            html: LSIcon("x", 14),
                            onclick: closeIntro,
                        }),
                    ]),
                    mail,
                    h("div.di-srcs", null, marked("intro.marked", { word })),
                    h("div.di-guess", { "aria-live": "polite" }, [
                        h("span", { text: t("intro.guess") }),
                        h("div.d-row", null, [
                            h("input.d-input", {
                                type: "text",
                                "data-k": "known",
                                "aria-label": t("intro.knownLabel"),
                                placeholder: t("intro.knownPlaceholder"),
                                value: st.known,
                                onkeydown: function (e: Event) {
                                    if ((e as KeyboardEvent).key === "Enter") add();
                                },
                            }),
                            h("button.d-btn", {
                                type: "button",
                                "data-k": "add",
                                text: t("intro.add"),
                                onclick: add,
                            }),
                        ]),
                    ]),
                    h("div.d-row", null, [
                        h("button.d-btn.d-btn--primary", {
                            type: "button",
                            "data-k": "to-chat",
                            html: icon("zap", t("intro.openInChat")),
                            onclick: function () {
                                opts.go?.("chat");
                            },
                        }),
                        h("span.d-muted.d-small", { text: t("intro.inChat") }),
                    ]),
                ]
            );
        }

        function pitch(left: HTMLElement): void {
            left.appendChild(
                h("div.di-head", null, [
                    h("h3.di-title", { text: t("pitch.title") }),
                    h("span.d-muted.d-small", { text: t("pitch.sub") }),
                ])
            );
            left.appendChild(
                h(
                    "div.di-starters",
                    { "data-part": "starters" },
                    STARTERS.map((s, i) => {
                        const title = t("starters." + s + ".title");
                        return h("article.di-panel.di-starter", null, [
                            h("div", null, [
                                h("h4", { text: title }),
                                h("p", { text: t("starters." + s + ".desc") }),
                            ]),
                            h("button.d-btn", {
                                type: "button",
                                "data-k": "starter-" + String(i),
                                html: icon("sparkles", t("pitch.draftInChat")),
                                "aria-label": t("pitch.draftInChatAria", { title }),
                                onclick: function () {
                                    opts.go?.("chat");
                                },
                            }),
                        ]);
                    })
                )
            );
        }

        function paint(): void {
            const active = document.activeElement;
            const key =
                refocus ?? (active && root.contains(active) ? active.getAttribute("data-k") : null);
            const open = st.screen === "find" && !!st.intro;
            refocus = null;
            main.textContent = "";
            main.className = "di-main" + (open ? " has-intro" : "");
            // While the draft is open the list behind it is out of reach, as under any side panel.
            const left = h("div.di-left", { inert: open ? true : null }, [nav()]);
            main.appendChild(left);
            if (st.screen === "pitch") pitch(left);
            else find(left);
            if (open) {
                main.appendChild(h("div.di-scrim", { "aria-hidden": "true" }));
                main.appendChild(sheet());
            }
            D.focus(root, PARTS[st.step]);
            if (key)
                root.querySelector<HTMLElement>('[data-k="' + key + '"]')?.focus({
                    preventScroll: true,
                });
        }

        function setStep(i: number, o?: StepOptions): void {
            const now = still || !!o?.instant;
            tl.cancel();
            reset();
            st.step = i;
            st.screen = i === 4 ? "pitch" : "find";
            const firstFund = FUNDS[0]?.id ?? null;
            if (i === 2) st.intro = firstFund;
            if (i === 3) st.saved = true;
            if (now) {
                paint();
                return;
            }
            if (i === 1) search();
            else if (i === 2 && firstFund) draftIntro(firstFund, false);
            else if (i === 3) save(false);
            else paint();
        }

        reset();
        st.step = 1;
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
