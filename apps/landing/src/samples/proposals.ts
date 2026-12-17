/*
 * Proposals sample: a small non-profit (the fictional Acme Reads) writes a
 * grant application from what its sources can prove.
 * Steps match the Proposals journey:
 * 0 profile · 1 funders · 2 checklist · 3 draft · 4 review · 5 export.
 *
 * Readiness and the findings are computed the way the app computes them (70%
 * required sections, 30% checklist; an answer more than a tenth over its word
 * limit counts as over), so ticking a box or approving a section moves the
 * number. Word counts are the English drafts' counts, kept here as numbers so
 * the readiness is the same in both languages.
 *
 * Words come from src/messages/<locale>/samples/proposals.json through opts.t.
 * Names (funders, files), numbers and amounts stay here; anything in a
 * language (facts, drafts, quotes, dates, checklist rows) is in the catalogue.
 */
import { LSIcon } from "./icons";
import { D, R, type Kid, type Sample, type StepOptions } from "./runtime";

const h = R.h;
const esc = R.esc;

D.css(
    "proposals",
    [
        ".dp-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:10px;padding:12px 14px 16px}",
        ".dp-tabbtn{padding:3px 9px;margin:-3px -9px;border-radius:var(--r-sm)}",
        ".dp-nav{display:none;align-self:flex-start;flex-wrap:wrap;max-width:100%}",
        ".dp-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px}",
        ".dp-title{font-size:16px;line-height:1.25;font-weight:600;letter-spacing:-0.01em;color:var(--ink)}",
        ".dp-title em{font-style:normal;color:var(--accent-ink)}",
        ".dp-panel{border:1px solid var(--line);border-radius:var(--r-md);background:var(--panel);min-width:0}",
        ".d-root .dp-panel[data-part]{border-radius:var(--r-md)}",
        /* room for the focus ring around a group that has no border of its own */
        ".dp-pad{padding:6px;margin:-2px -6px}",
        ".dp-h{margin:0;font-size:12.5px;font-weight:600;color:var(--ink);display:flex;align-items:baseline;gap:8px}",
        ".dp-h span{font-weight:400;font-size:11.5px;color:var(--ink-3)}",
        ".dp-link{color:var(--accent-ink);font-size:inherit}",
        ".dp-link:hover{text-decoration:underline}",
        ".dp-status{display:flex;align-items:center;gap:8px;color:var(--ink-3);font-size:12px}",
        ".dp-grow i{animation:dp-grow .6s var(--ease) both}",
        "@keyframes dp-grow{from{width:0}}",
        /* fit meter: ink below the threshold, accent at 70 and above */
        ".dp-fit{display:inline-grid;grid-template-columns:44px auto;align-items:center;gap:7px;flex-shrink:0}",
        ".dp-fit__t{display:block;height:6px;border-radius:var(--r-full);background:var(--line);overflow:hidden}",
        ".dp-fit__t i{display:block;height:100%;border-radius:inherit;background:var(--ink-2)}",
        ".dp-fit.is-high .dp-fit__t i{background:var(--accent)}",
        ".dp-fit b{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--ink);min-width:17px}",
        /* profile */
        ".dp-profile{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:12px;align-items:start}",
        ".dp-facts{overflow:hidden}",
        ".dp-fact{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 10px;width:100%;padding:7px 12px 8px;align-items:center}",
        ".dp-fact:hover{background:var(--panel-2)}",
        ".dp-fact[aria-pressed=true]{background:var(--accent-soft)}",
        ".dp-fact__k{color:var(--ink-3);font-size:12px}",
        ".dp-fact__v{grid-column:1/-1;color:var(--ink)}",
        ".dp-fact .d-chip{min-width:0}",
        ".dp-proof{display:flex;flex-direction:column;gap:8px;padding:12px;background:var(--bg-2)}",
        ".dp-src{display:flex;align-items:center;gap:8px;padding:5px 12px;border-top:1px solid var(--line-2);font-size:12px;color:var(--ink-2);min-width:0}",
        ".dp-src.is-on{background:var(--accent-soft);color:var(--ink)}",
        /* funders */
        ".dp-find{display:grid;grid-template-columns:minmax(0,1fr) 150px auto auto;gap:10px;align-items:end;padding:9px 12px}",
        ".dp-field{display:flex;flex-direction:column;gap:3px;min-width:0}",
        ".dp-field>span{font-size:11.5px;color:var(--ink-3)}",
        ".dp-web{display:flex;align-items:center;gap:6px;height:31px;font-size:12px;color:var(--ink-2);white-space:nowrap;cursor:pointer}",
        ".dp-funders{display:flex;flex-direction:column;gap:8px}",
        ".dp-funder{padding:8px 12px 9px;display:flex;flex-direction:column;gap:5px}",
        ".dp-funder__top{display:flex;align-items:center;gap:10px;min-width:0}",
        ".dp-funder__name{display:flex;align-items:baseline;gap:8px;min-width:0;flex:1}",
        ".dp-funder__name b{font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
        ".dp-soon{color:var(--warn-ink)}",
        ".dp-why{display:grid;grid-template-columns:70px minmax(0,1fr);gap:2px 10px;margin:0;font-size:12.5px;line-height:1.4}",
        ".dp-why dt{color:var(--ink-3);font-size:11.5px;padding-top:1px}",
        ".dp-why dd{margin:0;color:var(--ink-2)}",
        ".dp-foot{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 16px}",
        ".dp-skelcard{display:flex;flex-direction:column;gap:9px;padding:13px 12px}",
        ".dp-funders .dp-skelcard{min-height:84px}",
        ".dp-check .dp-skelcard{min-height:58px}",
        ".dp-review .dp-skelcard{min-height:150px}",
        /* an application */
        ".dp-apphead{display:flex;align-items:center;gap:8px;min-width:0}",
        ".dp-apptitle{font-size:14px;font-weight:600;color:var(--ink)}",
        ".dp-due{white-space:nowrap}",
        ".dp-ready{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--ink-3);white-space:nowrap}",
        ".dp-ready .d-bar-track{width:46px}",
        ".dp-appbtns{display:flex;gap:8px}",
        ".dp-main .d-bar-fill{display:block}",
        ".dp-seg{flex-wrap:wrap;align-self:flex-start;max-width:100%}",
        ".dp-write{display:grid;grid-template-columns:minmax(0,1.9fr) minmax(204px,1fr);gap:12px;align-items:start}",
        ".dp-editor{padding:10px 12px;display:flex;flex-direction:column;gap:8px}",
        ".dp-q{margin:0;font-size:14px;font-weight:600;color:var(--ink)}",
        /* like the app's own answer box: eleven lines, then it scrolls */
        ".dp-draft{font-size:13px;line-height:1.55;color:var(--ink);padding:9px 11px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--bg-2);min-height:104px;max-height:243px;overflow:auto}",
        ".dp-draft--empty{display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:8px;border-style:dashed;background:transparent;color:var(--ink-2)}",
        ".dp-draft--busy{position:relative}",
        ".dp-ghost{visibility:hidden}",
        ".dp-skels{position:absolute;left:11px;right:11px;top:15px;bottom:11px;display:flex;flex-direction:column;gap:12px;overflow:hidden}",
        ".dp-cite{color:var(--accent-ink);font-family:var(--font-mono);font-size:.85em;font-weight:500;white-space:nowrap}",
        ".dp-meter{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:11.5px;color:var(--ink-3)}",
        ".dp-meter__t{width:88px;height:4px;border-radius:var(--r-full);background:var(--line);overflow:hidden}",
        ".dp-meter__t i{display:block;height:100%;border-radius:inherit;background:var(--ink-3)}",
        ".dp-meter.is-over .dp-meter__t i{background:var(--warn)}",
        ".dp-meter.is-over .dp-words{color:var(--warn-ink)}",
        ".dp-words{font-variant-numeric:tabular-nums}",
        ".dp-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding-top:8px;border-top:1px solid var(--line-2);position:relative}",
        ".dp-menu{position:absolute;left:0;bottom:calc(100% - 4px);min-width:212px;padding:4px;background:var(--panel);border:1px solid var(--line);border-radius:var(--r-md);box-shadow:var(--shadow-3);z-index:4}",
        ".dp-menu button{display:block;width:100%;padding:6px 9px;border-radius:var(--r-sm);font-size:12.5px}",
        ".dp-menu button:hover{background:var(--panel-2)}",
        ".dp-custom{display:flex;gap:6px;flex-basis:100%}",
        ".dp-evi{padding:10px 12px;display:flex;flex-direction:column;gap:9px}",
        ".dp-evlist{display:flex;flex-direction:column;gap:9px}",
        ".dp-ev{display:grid;grid-template-columns:auto minmax(0,1fr);gap:7px;align-items:start}",
        ".dp-ev__src{font-size:11.5px;font-weight:500;color:var(--ink)}",
        ".dp-ev__q{font-size:11.5px;line-height:1.45;color:var(--ink-2);margin-top:2px}",
        ".dp-gaps{padding:8px 10px;border-radius:var(--r-sm);background:var(--warn-soft);color:var(--warn-ink);font-size:12px}",
        ".dp-gaps b{display:block;font-size:11.5px;font-weight:600;margin-bottom:2px}",
        ".dp-gaps ul{list-style:disc;padding-left:16px}",
        /* checklist */
        ".dp-check{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 14px;align-items:start}",
        ".dp-col{display:flex;flex-direction:column;gap:9px;min-width:0}",
        ".dp-group .dp-h{margin-bottom:4px}",
        ".dp-rows{overflow:hidden}",
        ".dp-rowc{display:flex;align-items:center;gap:9px;padding:4px 10px;font-size:12.5px;min-width:0}",
        ".dp-rowc+.dp-rowc{border-top:1px solid var(--line-2)}",
        "label.dp-rowc{cursor:pointer}",
        "label.dp-rowc:hover{background:var(--panel-2)}",
        ".dp-rowc__t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
        ".dp-rowc.is-done .dp-rowc__t{color:var(--ink-3)}",
        /* review */
        ".dp-review{display:flex;flex-direction:column;gap:10px}",
        ".dp-score{padding:10px 12px;display:flex;flex-direction:column;gap:7px}",
        ".dp-score .d-bar-track{height:7px}",
        ".dp-headline{font-size:14px;font-weight:600;color:var(--ink);font-variant-numeric:tabular-nums;white-space:nowrap}",
        ".dp-blockers{color:var(--danger-ink);font-size:12px;white-space:nowrap}",
        ".dp-findings>*+*{border-top:1px solid var(--line-2)}",
        ".dp-finding{display:grid;grid-template-columns:66px minmax(0,1fr) auto;gap:4px 12px;align-items:start;padding:8px 12px}",
        ".dp-finding__m{color:var(--ink)}",
        /* request */
        ".dp-request{display:flex;flex-direction:column;gap:9px;padding:10px 12px}",
        ".dp-reqtext{font-family:var(--font-mono);font-size:11.5px;line-height:1.55;color:var(--ink-2);white-space:pre-wrap;padding:9px 11px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--bg-2)}",
        /* preview and export */
        ".dp-preview{display:grid;grid-template-columns:minmax(0,1fr) 288px;gap:12px;align-items:start}",
        ".dp-doc{padding:12px 16px;max-height:336px;overflow:auto;display:flex;flex-direction:column;gap:9px}",
        ".dp-doc h4{margin:0;font-size:15px;font-weight:600;color:var(--ink)}",
        ".dp-doc h5{margin:0 0 2px;font-size:12.5px;font-weight:600;color:var(--ink)}",
        ".dp-doc p{font-size:12.5px;line-height:1.5;color:var(--ink-2)}",
        ".dp-export{display:flex;flex-direction:column;gap:10px}",
        ".dp-done{display:flex;gap:8px;align-items:flex-start;color:var(--ok-ink);font-weight:500;line-height:1.4}",
        ".dp-done svg{margin-top:2px}",
        ".dp-lib{overflow:hidden}",
        ".dp-libhead{padding:9px 12px 7px}",
        ".dp-ans{display:flex;align-items:center;gap:8px;padding:6px 12px;border-top:1px solid var(--line-2);min-width:0}",
        /* home and library */
        ".dp-home{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:12px;align-items:start}",
        ".dp-todo{display:flex;align-items:center;gap:10px;padding:8px 12px;min-width:0}",
        ".dp-todo+.dp-todo{border-top:1px solid var(--line-2)}",
        ".dp-phead{display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:9px 12px 7px}",
        ".dp-saved{padding:9px 12px;display:flex;flex-direction:column;gap:6px;min-width:0}",
        ".dp-saved+.dp-saved{border-top:1px solid var(--line-2)}",
        ".dp-saved p{font-size:12.5px;line-height:1.5;color:var(--ink-2)}",
        "@container demo (max-width:760px){.dp-due{display:none}.dp-preview{grid-template-columns:minmax(0,1fr) 232px}}",
        "@container demo (max-width:560px){",
        ".dp-main{padding:10px 12px 12px}",
        ".dp-nav{display:inline-flex}",
        ".dp-nav button,.dp-seg button{padding:3px 7px}",
        ".dp-profile,.dp-write,.dp-preview,.dp-check,.dp-home{grid-template-columns:minmax(0,1fr)}",
        ".dp-find{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}",
        ".dp-find .dp-field:first-child{grid-column:1/-1}",
        ".dp-find .d-btn{grid-column:1/-1}",
        ".dp-funder__top{flex-wrap:wrap}",
        ".dp-funder__name{flex-basis:100%;flex-direction:column;gap:0}",
        ".dp-why{grid-template-columns:minmax(0,1fr);gap:0}",
        ".dp-why dd{margin-bottom:3px}",
        ".dp-apphead{flex-wrap:wrap}",
        ".dp-apptitle,.dp-appbtns{flex-basis:100%}",
        ".dp-finding{grid-template-columns:minmax(0,1fr)}",
        ".dp-doc{max-height:230px}",
        ".dp-cnt{display:none}",
        "}",
    ].join("")
);

/* ── Sample data: Acme Reads, a fictional after-school literacy non-profit ── */

/** A profile fact: its words are in the catalogue (facts.<id>: label, value, quote and the quote's marked parts m1, m2). */
interface Fact {
    id: string;
    src: string;
    page: number;
    marks: number;
}
const FACTS: [Fact, ...Fact[]] = [
    { id: "mission", src: "Annual report 2025.pdf", page: 2, marks: 1 },
    { id: "programs", src: "Programme handbook.docx", page: 4, marks: 1 },
    { id: "serves", src: "Evaluation report 2025-26.pdf", page: 3, marks: 2 },
    { id: "outcomes", src: "Evaluation report 2025-26.pdf", page: 7, marks: 1 },
    { id: "budget", src: "FY2026 budget.pdf", page: 1, marks: 2 },
];
/** The files the profile was read from, in the order the facts first cite them. */
const SOURCES = FACTS.map(f => f.src).filter((s, i, all) => all.indexOf(s) === i);

/*
 * A funder (words in funders.data.<id>: why it fits, concerns, deadline date,
 * when to submit). `days`, the range and `ask` shape the application Apply opens.
 */
interface Funder {
    id: string;
    name: string;
    from: "grants_gov" | "web";
    upTo: string;
    days: number | null;
    min: string;
    max: string;
    ask: string;
    fit: number;
}
const FUNDERS: [Funder, ...Funder[]] = [
    {
        id: "resilience",
        name: "Community Resilience Fund 2026",
        from: "grants_gov",
        upTo: "$75k",
        days: 6,
        min: "25,000",
        max: "75,000",
        ask: "$60,000",
        fit: 86,
    },
    {
        id: "cascade",
        name: "Cascade Learning Trust",
        from: "web",
        upTo: "$40k",
        days: 41,
        min: "10,000",
        max: "40,000",
        ask: "$40,000",
        fit: 78,
    },
    {
        id: "alderwen",
        name: "Alderwen Family Foundation",
        from: "web",
        upTo: "$15k",
        days: null,
        min: "5,000",
        max: "15,000",
        ask: "$15,000",
        fit: 64,
    },
];

type Variant = "base" | "tighten" | "specific" | "plainer" | "stronger";
/** The statement of need as drafted, and as each rewrite reads (sections.need.<variant>), with its word count. */
const NEED_WORDS: Record<Variant, number> = {
    base: 117,
    tighten: 87,
    specific: 88,
    plainer: 97,
    stronger: 89,
};
const PRESETS: (Variant | "custom")[] = ["tighten", "specific", "plainer", "stronger", "custom"];

/** An evidence excerpt: the file and page here, the words in sections.<id>.ev<n>. */
interface Evidence {
    src: string;
    page: number;
}
/** An application section (sections.<id>: the question, the draft, its excerpts and the gap it names). */
interface Section {
    id: string;
    limit: number;
    words: number;
    ev?: Evidence[];
}
const SECTIONS: [Section, ...Section[]] = [
    { id: "background", limit: 100, words: 40 },
    {
        id: "need",
        limit: 100,
        words: 0,
        ev: [
            { src: "Needs assessment 2025.pdf", page: 3 },
            { src: "Evaluation report 2025-26.pdf", page: 7 },
        ],
    },
    { id: "programme", limit: 150, words: 42 },
    { id: "serves", limit: 80, words: 28 },
    { id: "outcomes", limit: 120, words: 40 },
    { id: "budget", limit: 120, words: 27 },
    {
        id: "plan",
        limit: 100,
        words: 41,
        ev: [
            { src: "FY2026 budget.pdf", page: 1 },
            { src: "Annual report 2025.pdf", page: 9 },
        ],
    },
];
const NEED_I = 1;
const PLAN_I = 6;

/*
 * Checklist rows a person ticks (checklist.rows.<id>). Section rows come from
 * SECTIONS and tick themselves when the section is approved. The deadline and
 * the budget come from the funder being applied to.
 */
type Kind = "eligibility" | "deadline" | "budget" | "attachments" | "sections" | "format";
interface Check {
    id: string;
    kind: Kind;
}
const CHECKS: Check[] = [
    { id: "e1", kind: "eligibility" },
    { id: "e2", kind: "eligibility" },
    { id: "d1", kind: "deadline" },
    { id: "b1", kind: "budget" },
    { id: "a1", kind: "attachments" },
    { id: "a2", kind: "attachments" },
    { id: "f1", kind: "format" },
];
const COLUMNS: Kind[][] = [
    ["eligibility", "deadline", "budget", "attachments"],
    ["sections", "format"],
];

type SectionStatus = "empty" | "drafted" | "edited" | "approved";
type AppStatus = "in_progress" | "in_review" | "ready";
type Severity = "blocker" | "warning" | "note";
const CREDIT: Record<SectionStatus, number> = { empty: 0, drafted: 0.6, edited: 0.85, approved: 1 };
const SEVERITY_BADGE: Record<Severity, string> = {
    blocker: ".d-badge--danger",
    warning: ".d-badge--warn",
    note: "",
};
const STATUS_BADGE: Record<AppStatus, string> = {
    in_progress: ".d-badge--accent",
    in_review: ".d-badge--info",
    ready: ".d-badge--ok",
};
type Screen = "home" | "app" | "funders" | "profile" | "library";
type Tab = "write" | "checklist" | "review" | "request" | "preview";
const SCREENS: Screen[] = ["home", "app", "funders", "profile", "library"];
/** Each screen's name in the catalogue (screens.<name>): the application screen is the app's Write. */
const SCREEN_KEYS = ["home", "write", "funders", "profile", "library"];
const PARTS = ["profile", "funders", "checklist", "draft", "review", "export"];
type Busy =
    | "funders-1"
    | "funders-2"
    | "read-1"
    | "read-2"
    | "read-3"
    | "draft"
    | "rewrite"
    | "review-1"
    | "review-2"
    | "export";

interface Finding {
    sev: Severity;
    sec?: number;
    msg: string;
    tip?: string;
}

function icon(name: string, label: string | null, size?: number): string {
    return LSIcon(name, size ?? 13) + (label ? "<span>" + esc(label) + "</span>" : "");
}

const sample: Sample = {
    steps: 6,
    mount: function (root, opts) {
        const t = opts.t;
        const still = opts.reduced;
        const tl = D.timeline();
        const st: {
            step: number;
            screen: Screen;
            tab: Tab;
            status: SectionStatus[];
            variant: Variant;
            checks: Record<string, boolean>;
            saved: Record<number, boolean>;
            exported: boolean;
            appStatus: AppStatus;
            funder: number;
            fact: number;
            sec: number;
            focus: string;
            where: string;
            web: boolean;
            reqMode: "paste" | "link" | "sources";
            libOpen: number;
            menu: boolean;
            custom: boolean;
            busy: Busy | null;
            /** Which region fades in on this paint. */
            fresh: string | null;
        } = {
            step: 3,
            screen: "app",
            tab: "write",
            status: [],
            variant: "base",
            checks: {},
            saved: {},
            exported: false,
            appStatus: "in_progress",
            funder: 0,
            fact: 3,
            sec: NEED_I,
            focus: "",
            where: "",
            web: true,
            reqMode: "sources",
            libOpen: 0,
            menu: false,
            custom: false,
            busy: null,
            fresh: null,
        };
        const frame = D.frame(root, {
            icon: "pen-line",
            title: t("app.title"),
            tabs: SCREEN_KEYS.map(k => t("screens." + k)),
            active: 1,
        });
        const main = h("div.dp-main");
        frame.body.appendChild(main);

        // The frame draws its tabs as labels; give each a real button.
        const tabButtons = Array.from(frame.bar.querySelectorAll<HTMLElement>(".d-tab")).map(
            function (el, i) {
                const b = h("button.dp-tabbtn", {
                    type: "button",
                    "data-k": "tab-" + i,
                    text: el.textContent,
                    onclick: function () {
                        go(SCREENS[i] ?? "home");
                    },
                });
                el.textContent = "";
                el.appendChild(b);
                return b;
            }
        );

        /** The application as the journey finds it: five answers approved, one over its limit, one missing. */
        function reset(finished: boolean): void {
            st.status = finished
                ? SECTIONS.map((): SectionStatus => "approved")
                : ["approved", "drafted", "approved", "approved", "approved", "approved", "empty"];
            st.variant = finished ? "tighten" : "base";
            st.checks = {
                e1: true,
                e2: true,
                d1: true,
                b1: true,
                a1: true,
                a2: finished,
                f1: true,
            };
            st.saved = { 0: true, 3: true, 4: true };
            st.exported = finished;
            // The status is the person's to set; a review moves an application in progress to In review.
            st.appStatus = finished ? "ready" : "in_progress";
            st.funder = 0;
            st.fact = 3;
            st.sec = NEED_I;
            st.focus = t("funders.focusValue");
            st.where = t("funders.whereValue");
            st.web = true;
            st.reqMode = "sources";
            st.libOpen = 0;
            st.menu = false;
            st.custom = false;
            st.busy = null;
            st.fresh = null;
        }

        /* ── What the numbers are made of ── */
        function funder(): Funder {
            return FUNDERS[st.funder] ?? FUNDERS[0];
        }
        function section(i: number): Section {
            return SECTIONS[i] ?? SECTIONS[0];
        }
        function question(i: number): string {
            return t("sections." + section(i).id + ".q");
        }
        function statusOf(i: number): SectionStatus {
            return st.status[i] ?? "empty";
        }
        /** The deadline row and the request's last line: when to submit, for the funder being applied to. */
        function by(): string {
            return t("funders.data." + funder().id + ".by");
        }
        function checkText(c: Check): string {
            if (c.id === "d1") return by();
            if (c.id === "b1")
                return t("checklist.rows.b1", { min: funder().min, max: funder().max });
            return t("checklist.rows." + c.id);
        }
        function dueWords(f: Funder): string {
            return f.days == null
                ? t("application.noDeadline")
                : t("application.dueIn", { days: f.days });
        }
        function draftOf(i: number): string {
            return i === NEED_I
                ? t("sections.need." + st.variant)
                : t("sections." + section(i).id + ".text", { ask: funder().ask });
        }
        function wordsOf(i: number): number {
            if (statusOf(i) === "empty") return 0;
            return i === NEED_I ? NEED_WORDS[st.variant] : section(i).words;
        }
        // The review allows a tenth over before it calls an answer too long.
        function tooLong(i: number): boolean {
            return wordsOf(i) > section(i).limit * 1.1;
        }
        function checklistCount(): { done: number; total: number } {
            let done = 0;
            CHECKS.forEach(c => {
                if (st.checks[c.id]) done++;
            });
            st.status.forEach(s => {
                if (s === "approved") done++;
            });
            return { done: done, total: CHECKS.length + SECTIONS.length };
        }
        function readiness(): number {
            let sections = 0;
            let ticked = 0;
            st.status.forEach((s, i) => {
                sections += tooLong(i) ? Math.min(CREDIT[s], 0.6) : CREDIT[s];
            });
            CHECKS.forEach(c => {
                if (st.checks[c.id]) ticked++;
            });
            return Math.round(
                ((sections / SECTIONS.length) * 0.7 + (ticked / CHECKS.length) * 0.3) * 100
            );
        }
        function findings(): Finding[] {
            const out: Finding[] = [];
            SECTIONS.forEach((_, i) => {
                if (statusOf(i) === "empty")
                    out.push({
                        sev: "blocker",
                        sec: i,
                        msg: t("review.missing", { question: question(i) }),
                        tip: t("review.missingTip"),
                    });
                else if (tooLong(i))
                    out.push({
                        sev: "warning",
                        sec: i,
                        msg: t("review.overLimit", {
                            section: question(i),
                            words: wordsOf(i),
                            limit: section(i).limit,
                        }),
                        tip: t("review.overLimitTip"),
                    });
            });
            CHECKS.forEach(c => {
                if (st.checks[c.id]) return;
                if (c.kind === "eligibility")
                    out.push({
                        sev: "warning",
                        msg: t("review.eligibility", { rule: checkText(c) }),
                        tip: t("review.eligibilityTip"),
                    });
                if (c.kind === "attachments")
                    out.push({ sev: "note", msg: t("review.attachment", { item: checkText(c) }) });
            });
            const rank: Record<Severity, number> = { blocker: 0, warning: 1, note: 2 };
            return out.sort((a, b) => rank[a.sev] - rank[b.sev]);
        }
        function emptyCount(): number {
            return st.status.filter(s => s === "empty").length;
        }

        /** A quote with its marked parts (m1, m2 in the catalogue) picked out. */
        function marked(key: string, marks: number): string {
            const values: Record<string, string> = {};
            for (let m = 1; m <= marks; m++) values["m" + m] = String.fromCharCode(m);
            return t(key + ".quote", values)
                .split(/([\u0001\u0002])/)
                .map(part =>
                    part.length === 1 && part.charCodeAt(0) <= 2
                        ? "<mark>" + esc(t(key + ".m" + part.charCodeAt(0))) + "</mark>"
                        : esc(part)
                )
                .join("");
        }
        /** A sentence with a link inside it: the catalogue marks where the link goes with {name}. */
        function withLink(
            key: string,
            values: Record<string, string | number>,
            name: string,
            link: HTMLElement
        ): Kid[] {
            const parts = t(key, { ...values, [name]: "\u0001" }).split("\u0001");
            return [parts[0] ?? "", link, parts[1] ?? ""];
        }
        /** Text with its [n] citations picked out. Built from text nodes, never markup. */
        function cited(text: string): Kid[] {
            // A no-break space keeps each citation on the line of the word it follows.
            return text
                .replace(/ \[/g, " [")
                .split(/\[(\d+)\]/)
                .map((part, i) =>
                    i % 2
                        ? h("span.dp-cite", {
                              text: "[" + part + "]",
                              title: t("common.source", { n: part }),
                          })
                        : part
                );
        }
        function fit(v: number, grow?: boolean): HTMLElement {
            return h(
                "span.dp-fit" + (v >= 70 ? ".is-high" : "") + (grow ? ".dp-grow" : ""),
                {
                    role: "img",
                    title: t("common.fit", { value: v }),
                    "aria-label": t("common.fit", { value: v }),
                },
                [
                    h("span.dp-fit__t", null, [h("i", { style: "width:" + v + "%" })]),
                    h("b", { text: String(v) }),
                ]
            );
        }

        /* ── Moves ── */
        function go(screen: Screen, tab?: Tab): void {
            tl.cancel();
            st.busy = null;
            st.menu = false;
            st.custom = false;
            st.screen = screen;
            if (tab) st.tab = tab;
            paint();
        }
        function openSection(i: number): void {
            st.sec = i;
            go("app", "write");
        }
        /** Take the entrance classes off once they have played, so the finished screen never depends on an animation clock still running. */
        function settle(): void {
            root.querySelectorAll<HTMLElement>(".d-fade,.dp-grow").forEach(el => {
                el.classList.remove("d-fade", "dp-grow");
                el.style.animationDelay = "";
            });
        }
        /** Run `phases` (ms, busy) one after another, then `done`. */
        function play(phases: [number, Busy][], done: () => void): void {
            tl.cancel();
            if (still) {
                st.busy = null;
                done();
                st.fresh = null;
                paint();
                return;
            }
            let at = 0;
            st.busy = phases[0]?.[1] ?? null;
            paint();
            phases.forEach((p, i) => {
                at += p[0];
                tl.at(at, function () {
                    const next = phases[i + 1];
                    st.busy = next ? next[1] : null;
                    if (!next) done();
                    paint();
                    st.fresh = null;
                    if (!next) tl.at(900, settle);
                });
            });
        }
        function findFunders(): void {
            st.screen = "funders";
            play(
                [
                    [550, "funders-1"],
                    [500, "funders-2"],
                ],
                function () {
                    st.fresh = "funders";
                }
            );
        }
        function readRequest(): void {
            st.screen = "app";
            st.tab = "checklist";
            play(
                [
                    [450, "read-1"],
                    [400, "read-2"],
                    [400, "read-3"],
                ],
                function () {
                    st.fresh = "checklist";
                }
            );
        }
        function draftSection(i: number): void {
            st.screen = "app";
            st.tab = "write";
            st.sec = i;
            st.menu = false;
            play([[850, "draft"]], function () {
                if (statusOf(i) === "empty") st.status[i] = "drafted";
                st.fresh = "draft";
            });
        }
        function rewrite(preset: Variant): void {
            st.menu = false;
            st.custom = false;
            play([[700, "rewrite"]], function () {
                st.variant = preset;
                st.status[NEED_I] = "drafted";
                st.fresh = "draft";
            });
        }
        function review(): void {
            st.screen = "app";
            st.tab = "review";
            play(
                [
                    [450, "review-1"],
                    [450, "review-2"],
                ],
                function () {
                    if (st.appStatus === "in_progress") st.appStatus = "in_review";
                    st.fresh = "review";
                }
            );
        }
        function exportToSources(): void {
            st.screen = "app";
            st.tab = "preview";
            st.exported = false;
            play([[550, "export"]], function () {
                st.exported = true;
                st.fresh = "export";
            });
        }

        /* ── Screens ── */
        function head(title: string, accent: string, sub?: string): HTMLElement {
            return h("div.dp-head", null, [
                h("h3.dp-title", { html: esc(title) + " <em>" + esc(accent) + "</em>" }),
                sub ? h("span.d-muted.d-small", { text: sub }) : null,
            ]);
        }
        function nav(): HTMLElement {
            return h(
                "div.d-seg.dp-nav",
                { role: "group", "aria-label": t("app.nav") },
                SCREENS.map(function (s, i) {
                    return h("button", {
                        type: "button",
                        "data-k": "nav-" + i,
                        "aria-pressed": st.screen === s ? "true" : "false",
                        text: t("screens." + (SCREEN_KEYS[i] ?? "")),
                        onclick: function () {
                            go(s);
                        },
                    });
                })
            );
        }
        function skeleton(lines: number[]): HTMLElement[] {
            return lines.map(w => h("div.d-skel", { style: "width:" + w + "%" }));
        }

        function home(): void {
            const written = SECTIONS.length - emptyCount();
            const blockers = findings().filter(f => f.sev === "blocker").length;
            const f = funder();
            const ready = readiness();
            const todos: { title: string; detail?: string; action: string; run: () => void }[] = [];
            // As in the app: a deadline shows up here in its last week, until the application is ready.
            if (f.days != null && f.days <= 7 && ready < 100)
                todos.push({
                    title: t("home.deadline", { application: f.name, days: f.days }),
                    detail: t("home.deadlineDetail", {
                        readiness: ready,
                        written: written,
                        total: SECTIONS.length,
                        blockers: blockers,
                    }),
                    action: t("home.open"),
                    run: function () {
                        go("app", "write");
                    },
                });
            todos.push({
                title: t("home.fundersToDecide", { count: 2 }),
                action: t("screens.funders"),
                run: function () {
                    go("funders");
                },
            });
            if (emptyCount())
                todos.push({
                    title: t("home.sectionsToWrite", { count: emptyCount(), application: f.name }),
                    action: t("home.draft"),
                    run: function () {
                        openSection(st.status.indexOf("empty"));
                    },
                });
            const when = t("common.twoDaysAgo");
            main.appendChild(
                head(
                    t("home.title"),
                    t("home.accent"),
                    [
                        t("home.subOpen", { count: 1 }),
                        t("home.subSaved", { count: 2 }),
                        t("home.subProfileBuilt", { time: when }),
                    ].join(" · ")
                )
            );
            const reviewLink = h("button.dp-link", {
                type: "button",
                "data-k": "review-profile",
                text: t("home.reviewIt"),
                onclick: function () {
                    go("profile");
                },
            });
            main.appendChild(
                h("div.dp-home", null, [
                    h(
                        "div.dp-panel",
                        null,
                        [
                            h("div.dp-phead", null, [
                                h("h4.dp-h", { text: t("home.todo") }),
                                h("span.d-muted.d-small", {
                                    text: t("home.todoCount", { count: todos.length }),
                                }),
                            ]),
                        ].concat(
                            todos.map(function (item, i) {
                                return h("div.dp-todo", null, [
                                    h("div.d-grow", null, [
                                        h("div.d-trunc", { text: item.title, title: item.title }),
                                        item.detail
                                            ? h("div.d-muted.d-small.d-trunc", {
                                                  text: item.detail,
                                              })
                                            : null,
                                    ]),
                                    h("button.d-btn", {
                                        type: "button",
                                        "data-k": "todo-" + i,
                                        text: item.action,
                                        onclick: item.run,
                                    }),
                                ]);
                            })
                        )
                    ),
                    h("div.d-col", { style: "gap:10px" }, [
                        h(
                            "div.dp-panel",
                            null,
                            [
                                h("div.dp-phead", null, [
                                    h("h4.dp-h", { text: t("home.fundersWorth") }),
                                    h("span.d-muted.d-small", {
                                        text: t("home.strongOf", {
                                            strong: 2,
                                            candidates: FUNDERS.length,
                                        }),
                                    }),
                                ]),
                            ].concat(
                                FUNDERS.slice(0, 2).map(function (x) {
                                    return h("div.dp-todo", null, [
                                        h("span.d-grow.d-trunc", { text: x.name }),
                                        fit(x.fit),
                                    ]);
                                })
                            )
                        ),
                        h(
                            "p.d-muted.d-small",
                            null,
                            withLink(
                                "home.profileNote",
                                { facts: FACTS.length, documents: SOURCES.length, time: when },
                                "review",
                                reviewLink
                            )
                        ),
                    ]),
                ])
            );
        }

        function profile(): void {
            const f = FACTS[st.fact] ?? FACTS[0];
            const key = "facts." + f.id;
            main.appendChild(
                head(
                    t("profile.title"),
                    t("profile.accent"),
                    t("profile.sub", {
                        facts: FACTS.length,
                        sources: SOURCES.length,
                        when: t("common.twoDaysAgo"),
                    })
                )
            );
            main.appendChild(
                h("div.dp-profile", null, [
                    h(
                        "div.dp-panel.dp-facts.d-list",
                        { "data-part": "profile" },
                        FACTS.map(function (fact, i) {
                            return h(
                                "button.dp-fact",
                                {
                                    type: "button",
                                    "data-k": "fact-" + i,
                                    "aria-pressed": st.fact === i ? "true" : "false",
                                    onclick: function () {
                                        st.fact = i;
                                        paint();
                                    },
                                },
                                [
                                    h("span.dp-fact__k", {
                                        text: t("facts." + fact.id + ".label"),
                                    }),
                                    h("span.d-chip", {
                                        html:
                                            icon("file-text", null, 11) +
                                            "<span class='d-trunc'>" +
                                            esc(fact.src) +
                                            "</span>",
                                    }),
                                    h("span.dp-fact__v", {
                                        text: t("facts." + fact.id + ".value"),
                                    }),
                                ]
                            );
                        })
                    ),
                    h("div.d-col", { style: "gap:10px" }, [
                        h("div.dp-panel.dp-proof", { "aria-live": "polite" }, [
                            h("div.d-row", null, [
                                h("span.d-label", { text: t(key + ".label") }),
                                h("span.d-grow"),
                                h("span.d-badge", { text: t("common.page", { page: f.page }) }),
                            ]),
                            h("div.d-muted.d-small.d-trunc", { text: f.src }),
                            h("p.d-quote", { html: marked(key, f.marks) }),
                            h("p.d-muted.d-small", { text: t("profile.note") }),
                        ]),
                        h(
                            "div.dp-panel",
                            null,
                            [
                                h("div.dp-phead", null, [
                                    h("h4.dp-h", { text: t("profile.sources") }),
                                    h("span.d-muted.d-small", {
                                        text: t("profile.read", { count: SOURCES.length }),
                                    }),
                                ]),
                            ].concat(
                                SOURCES.map(function (src) {
                                    const n = FACTS.filter(x => x.src === src).length;
                                    return h("div.dp-src" + (src === f.src ? ".is-on" : ""), null, [
                                        h("span", { html: LSIcon("file-text", 12) }),
                                        h("span.d-grow.d-trunc", { text: src }),
                                        h("span.d-muted.d-small", {
                                            text: t("profile.facts", { count: n }),
                                        }),
                                    ]);
                                })
                            )
                        ),
                    ]),
                ])
            );
        }

        function funders(): void {
            const searching = st.busy === "funders-1" || st.busy === "funders-2";
            const fresh = st.fresh === "funders";
            function onKey(e: Event): void {
                if ((e as KeyboardEvent).key === "Enter") findFunders();
            }
            const sub =
                st.busy === "funders-1"
                    ? st.web
                        ? t("funders.searchingWeb")
                        : t("funders.searching")
                    : st.busy === "funders-2"
                      ? t("funders.scoring")
                      : st.web
                        ? t("funders.subWeb")
                        : t("funders.subNoWeb");
            main.appendChild(head(t("funders.title"), t("funders.accent"), sub));
            main.appendChild(
                h("div.dp-panel.dp-find", null, [
                    h("label.dp-field", null, [
                        h("span", { text: t("funders.focus") }),
                        h("input.d-input", {
                            type: "text",
                            "data-k": "focus",
                            value: st.focus,
                            placeholder: t("funders.focusValue"),
                            oninput: function (e: Event) {
                                st.focus = (e.target as HTMLInputElement).value;
                            },
                            onkeydown: onKey,
                        }),
                    ]),
                    h("label.dp-field", null, [
                        h("span", { text: t("funders.where") }),
                        h("input.d-input", {
                            type: "text",
                            "data-k": "where",
                            value: st.where,
                            placeholder: t("funders.whereValue"),
                            oninput: function (e: Event) {
                                st.where = (e.target as HTMLInputElement).value;
                            },
                            onkeydown: onKey,
                        }),
                    ]),
                    h("label.dp-web", null, [
                        h("input.d-check", {
                            type: "checkbox",
                            "data-k": "web",
                            checked: st.web,
                            onchange: function (e: Event) {
                                st.web = (e.target as HTMLInputElement).checked;
                                paint();
                            },
                        }),
                        t("funders.includeWeb"),
                    ]),
                    h("button.d-btn.d-btn--primary", {
                        type: "button",
                        "data-k": "find",
                        disabled: searching,
                        text: t("funders.find"),
                        onclick: findFunders,
                    }),
                ])
            );
            const list = h("div.dp-funders.dp-pad", {
                "data-part": "funders",
                "aria-live": "polite",
                "aria-busy": searching ? "true" : "false",
            });
            if (searching) {
                [0, 1, 2].forEach(i =>
                    list.appendChild(
                        h(
                            "div.dp-panel.dp-skelcard",
                            null,
                            skeleton([34 + i * 6, 82 - i * 9, 58 + i * 7])
                        )
                    )
                );
            } else {
                FUNDERS.forEach(function (f, i) {
                    const key = "funders.data." + f.id;
                    list.appendChild(
                        h(
                            "article.dp-panel.dp-funder" + (fresh ? ".d-fade" : ""),
                            { style: fresh ? "animation-delay:" + i * 90 + "ms" : null },
                            [
                                h("div.dp-funder__top", null, [
                                    h("div.dp-funder__name", null, [
                                        h("b", { text: f.name, title: f.name }),
                                        h("span.d-muted.d-small.d-trunc", null, [
                                            t("funders.source." + f.from) +
                                                " · " +
                                                t("funders.upTo", { amount: f.upTo }) +
                                                " · ",
                                            h(
                                                "span" +
                                                    (f.days != null && f.days <= 14
                                                        ? ".dp-soon"
                                                        : ""),
                                                {
                                                    text:
                                                        f.days == null
                                                            ? t("funders.noCloseDate")
                                                            : t("funders.closesIn", {
                                                                  days: f.days,
                                                              }),
                                                }
                                            ),
                                        ]),
                                    ]),
                                    fit(f.fit, fresh),
                                    h("button.d-btn", {
                                        type: "button",
                                        "data-k": "apply-" + i,
                                        text: t("funders.apply"),
                                        "aria-label": t("funders.applyTo", { title: f.name }),
                                        onclick: function () {
                                            st.funder = i;
                                            readRequest();
                                        },
                                    }),
                                ]),
                                h("dl.dp-why", null, [
                                    h("dt", { text: t("funders.whyFits") }),
                                    h("dd", { text: t(key + ".why") }),
                                    h("dt", { text: t("funders.concerns") }),
                                    h("dd", { text: t(key + ".concern") }),
                                ]),
                            ]
                        )
                    );
                });
            }
            main.appendChild(list);
            const investors = h("button.dp-link", {
                type: "button",
                "data-k": "to-investors",
                text: t("funders.investors"),
                onclick: function () {
                    if (opts.go) opts.go("investors");
                    else R.toast(t("funders.investorsNote"));
                },
            });
            main.appendChild(
                h("div.dp-foot.d-muted.d-small", null, [
                    h("span", { text: t("funders.footer", { count: FUNDERS.length }) }),
                    h("span", null, withLink("funders.equity", {}, "link", investors)),
                ])
            );
        }

        function library(): void {
            const saved = Object.keys(st.saved)
                .map(Number)
                .sort((a, b) => a - b);
            main.appendChild(
                head(
                    t("library.title"),
                    t("library.accent"),
                    t("library.sub", { count: saved.length })
                )
            );
            main.appendChild(
                h(
                    "div.dp-panel",
                    null,
                    saved.map(function (i, n) {
                        const open = st.libOpen === n;
                        return h("div.dp-saved", null, [
                            h("div.d-row", null, [
                                h("div.d-grow", null, [
                                    h("div.dp-h", { text: question(i) }),
                                    h("div.d-muted.d-small.d-trunc", {
                                        text: t("library.from", { title: funder().name }),
                                    }),
                                ]),
                                h("button.d-btn.d-btn--ghost", {
                                    type: "button",
                                    "data-k": "ans-" + n,
                                    "aria-expanded": open ? "true" : "false",
                                    text: open ? t("library.hide") : t("library.show"),
                                    onclick: function () {
                                        st.libOpen = open ? -1 : n;
                                        paint();
                                    },
                                }),
                            ]),
                            open ? h("p", null, cited(draftOf(i))) : null,
                        ]);
                    })
                )
            );
        }

        function app(): void {
            const count = checklistCount();
            const list = findings();
            const ready = readiness();
            const empties = emptyCount();
            const busy = !!st.busy;
            const f = funder();
            main.appendChild(
                h("div.dp-apphead", null, [
                    h("span.dp-apptitle.d-trunc", { text: f.name, title: f.name }),
                    h("span.d-badge" + STATUS_BADGE[st.appStatus], {
                        text: t("application.status." + st.appStatus),
                    }),
                    h("span.d-muted.d-small.dp-due", {
                        text: dueWords(f),
                        title: f.days == null ? null : t("funders.data." + f.id + ".date"),
                    }),
                    h("span.d-grow"),
                    h("span.dp-ready", { title: t("application.ready", { value: ready }) }, [
                        h("span.d-bar-track", null, [
                            h("span.d-bar-fill", { style: "width:" + ready + "%" }),
                        ]),
                        h("span", { text: t("application.ready", { value: ready }) }),
                    ]),
                    h("span.dp-appbtns", null, [
                        h("button.d-btn" + (empties ? ".d-btn--primary" : ""), {
                            type: "button",
                            "data-k": "draft-all",
                            disabled: busy || !empties,
                            html: icon(
                                "sparkles",
                                !empties
                                    ? t("application.allDrafted")
                                    : empties === SECTIONS.length
                                      ? t("application.draftEvery")
                                      : t("application.draftSome", { count: empties })
                            ),
                            onclick: function () {
                                draftSection(st.status.indexOf("empty"));
                            },
                        }),
                        h("button.d-btn", {
                            type: "button",
                            "data-k": "export-head",
                            disabled: busy,
                            text: t("application.exportToSources"),
                            onclick: exportToSources,
                        }),
                    ]),
                ])
            );
            // The counts drop off the tabs when the window is narrow.
            const tabs: [Tab, string | null][] = [
                ["write", String(SECTIONS.length)],
                ["checklist", count.done + "/" + count.total],
                ["review", String(list.length)],
                ["request", null],
                ["preview", null],
            ];
            main.appendChild(
                h(
                    "div.d-seg.dp-seg",
                    { role: "group", "aria-label": t("application.tabsLabel") },
                    tabs.map(function ([id, n]) {
                        return h(
                            "button",
                            {
                                type: "button",
                                "data-k": "apptab-" + id,
                                "aria-pressed": st.tab === id ? "true" : "false",
                                onclick: function () {
                                    go("app", id);
                                },
                            },
                            [
                                t("application.tabs." + id),
                                n == null ? null : h("span.dp-cnt", { text: " · " + n }),
                            ]
                        );
                    })
                )
            );
            if (st.tab === "write") write();
            else if (st.tab === "checklist") checklist(count);
            else if (st.tab === "review") reviewTab(list, ready);
            else if (st.tab === "request") request();
            else preview();
        }

        function write(): void {
            const i = st.sec;
            const s = section(i);
            const status = statusOf(i);
            const working = st.busy === "draft" || st.busy === "rewrite";
            const fresh = st.fresh === "draft";
            const words = wordsOf(i);
            const over = words > s.limit;
            let body: HTMLElement;
            // The answer itself, hidden, holds the box at its final height while lines stand in for it.
            if (working)
                body = h("div.dp-draft.dp-draft--busy", { "aria-busy": "true" }, [
                    h("div.dp-ghost", { "aria-hidden": "true" }, cited(draftOf(i))),
                    h(
                        "div.dp-skels",
                        null,
                        skeleton([96, 88, 93, 71, 84, 90, 62, 95, 80, 87, 55, 91])
                    ),
                ]);
            else if (status === "empty")
                body = h("div.dp-draft.dp-draft--empty", null, [
                    h("span", { text: t("write.empty") }),
                    h("button.d-btn.d-btn--primary", {
                        type: "button",
                        "data-k": "draft-one",
                        html: icon("sparkles", t("write.draftFromSources")),
                        onclick: function () {
                            draftSection(i);
                        },
                    }),
                ]);
            else
                body = h(
                    "div.dp-draft" + (fresh ? ".d-fade" : ""),
                    {
                        tabindex: "0",
                        role: "group",
                        "aria-label": t("write.answerLabel", { question: question(i) }),
                    },
                    cited(draftOf(i))
                );

            const actions = h("div.dp-actions");
            if (i === NEED_I) {
                if (st.menu)
                    actions.appendChild(
                        h(
                            "div.dp-menu",
                            { role: "menu" },
                            PRESETS.map(function (p) {
                                return h("button", {
                                    type: "button",
                                    role: "menuitem",
                                    "data-k": "preset-" + p,
                                    text: t("write.presets." + p),
                                    onclick: function () {
                                        if (p !== "custom") {
                                            rewrite(p);
                                            return;
                                        }
                                        st.menu = false;
                                        st.custom = true;
                                        paint();
                                    },
                                });
                            })
                        )
                    );
                actions.appendChild(
                    h("button.d-btn", {
                        type: "button",
                        "data-k": "rewrite",
                        disabled: working,
                        "aria-haspopup": "menu",
                        "aria-expanded": st.menu ? "true" : "false",
                        html:
                            "<span>" +
                            esc(t("write.rewrite")) +
                            "</span>" +
                            LSIcon("chevron-down", 12),
                        onclick: function () {
                            st.menu = !st.menu;
                            paint();
                        },
                    })
                );
            }
            actions.appendChild(h("span.d-grow"));
            if (status !== "empty") {
                actions.appendChild(
                    st.saved[i]
                        ? h("button.d-btn", {
                              type: "button",
                              "data-k": "save-lib",
                              disabled: true,
                              html: icon("check", t("write.savedToLibrary")),
                          })
                        : h("button.d-btn", {
                              type: "button",
                              "data-k": "save-lib",
                              disabled: working,
                              text: t("write.saveToLibrary"),
                              onclick: function () {
                                  st.saved[i] = true;
                                  paint();
                                  R.toast(t("write.savedToLibrary"));
                              },
                          })
                );
                actions.appendChild(
                    status === "approved"
                        ? h("button.d-btn.d-btn--ghost", {
                              type: "button",
                              "data-k": "approve",
                              text: t("write.unapprove"),
                              onclick: function () {
                                  st.status[i] = "edited";
                                  paint();
                              },
                          })
                        : h("button.d-btn.d-btn--primary", {
                              type: "button",
                              "data-k": "approve",
                              disabled: working,
                              html: icon("check", t("write.approve")),
                              onclick: function () {
                                  st.status[i] = "approved";
                                  paint();
                                  R.toast(t("write.approved"));
                              },
                          })
                );
            }
            if (st.custom)
                actions.appendChild(
                    h("div.dp-custom", null, [
                        h("input.d-input", {
                            type: "text",
                            "data-k": "custom",
                            "aria-label": t("write.customLabel"),
                            placeholder: t("write.customPlaceholder"),
                        }),
                        h("button.d-btn", {
                            type: "button",
                            "data-k": "custom-go",
                            text: t("write.rewrite"),
                            onclick: function () {
                                st.custom = false;
                                paint();
                                R.toast(t("write.customNote"));
                            },
                        }),
                    ])
                );

            const evidence = h("aside.dp-panel.dp-evi", {
                "data-part": "draft",
                "aria-live": "polite",
            });
            const ev = status !== "empty" && !working ? s.ev : undefined;
            evidence.appendChild(
                h("h4.dp-h", null, [
                    t("write.evidence"),
                    h("span", {
                        text: ev ? t("write.cited", { count: ev.length }) : t("write.noneCited"),
                    }),
                ])
            );
            if (ev) {
                evidence.appendChild(
                    h(
                        "div.dp-evlist" + (fresh ? ".d-fade" : ""),
                        null,
                        ev.map(function (e, n) {
                            return h("div.dp-ev", null, [
                                h("span.dp-cite", { text: "[" + (n + 1) + "]" }),
                                h("div", null, [
                                    h("div.dp-ev__src.d-trunc", { title: e.src }, [
                                        e.src,
                                        h("span.d-muted", {
                                            text: " · " + t("write.page", { page: e.page }),
                                        }),
                                    ]),
                                    h("p.dp-ev__q", {
                                        text: t("sections." + s.id + ".ev" + (n + 1)),
                                    }),
                                ]),
                            ]);
                        })
                    )
                );
                evidence.appendChild(
                    h("div.dp-gaps", null, [
                        h("b", { text: t("write.gaps") }),
                        h("ul", null, [h("li", { text: t("sections." + s.id + ".gap") })]),
                    ])
                );
            } else evidence.appendChild(h("p.d-muted.d-small", { text: t("write.evidenceEmpty") }));

            const meter =
                t("write.wordsOf", { words: words, limit: s.limit }) +
                (over ? " · " + t("write.overLimit") : "");
            main.appendChild(
                h("div.dp-write", null, [
                    h(
                        "section.dp-panel.dp-editor",
                        { "data-part": "draft", "aria-live": "polite" },
                        [
                            h("div.d-row", { style: "align-items:baseline" }, [
                                h("h4.dp-q.d-trunc", { text: question(i) }),
                                h("span.d-muted.d-small", {
                                    style: "white-space:nowrap",
                                    text: t("write.position", { n: i + 1, total: SECTIONS.length }),
                                }),
                                h("span.d-grow"),
                                working
                                    ? h("span.d-badge.d-badge--accent", {
                                          text:
                                              st.busy === "rewrite"
                                                  ? t("write.rewriting")
                                                  : t("write.drafting"),
                                      })
                                    : h(
                                          "span.d-badge" +
                                              (status === "approved" ? ".d-badge--ok" : ""),
                                          { text: t("write.status." + status) }
                                      ),
                            ]),
                            body,
                            h("div.dp-meter" + (over ? ".is-over" : ""), null, [
                                h("span.dp-meter__t", null, [
                                    h("i", {
                                        style:
                                            "width:" + Math.min(100, (words / s.limit) * 100) + "%",
                                    }),
                                ]),
                                h("span.dp-words", { text: meter }),
                                status !== "empty"
                                    ? h("span", {
                                          text: t("write.drafted", {
                                              time: t("common.fourMinutesAgo"),
                                          }),
                                      })
                                    : null,
                            ]),
                            actions,
                        ]
                    ),
                    evidence,
                ])
            );
        }

        function checklist(count: { done: number; total: number }): void {
            const box = h("div.dp-check.dp-pad", {
                "data-part": "checklist",
                "aria-live": "polite",
                "aria-busy": st.busy ? "true" : "false",
            });
            const reading =
                st.busy === "read-1"
                    ? t("checklist.reading")
                    : st.busy === "read-2"
                      ? t("checklist.extracting")
                      : st.busy === "read-3"
                        ? t("checklist.building")
                        : null;
            main.appendChild(
                h("div.d-row", null, [
                    reading
                        ? null
                        : h("span.d-badge" + (count.done === count.total ? ".d-badge--ok" : ""), {
                              text: t("checklist.doneOf", { done: count.done, total: count.total }),
                          }),
                    h("span.d-muted.d-small", { text: reading ?? t("checklist.builtFrom") }),
                ])
            );
            main.appendChild(box);
            if (reading) {
                [0, 1].forEach(c =>
                    box.appendChild(
                        h(
                            "div.dp-col",
                            null,
                            [0, 1, 2, 3].map(i =>
                                h(
                                    "div.dp-panel.dp-skelcard",
                                    null,
                                    skeleton([28, 86 - i * 12 - c * 8])
                                )
                            )
                        )
                    )
                );
                return;
            }
            const fresh = st.fresh === "checklist";
            let n = 0;
            COLUMNS.forEach(function (kinds) {
                box.appendChild(
                    h(
                        "div.dp-col",
                        null,
                        kinds.map(function (kind) {
                            let rows: HTMLElement[];
                            if (kind === "sections")
                                rows = SECTIONS.map(function (_, i) {
                                    const done = statusOf(i) === "approved";
                                    const q = question(i);
                                    return h("div.dp-rowc" + (done ? ".is-done" : ""), null, [
                                        h("input.d-check", {
                                            type: "checkbox",
                                            checked: done,
                                            disabled: true,
                                            "aria-label": q,
                                        }),
                                        h("span.dp-rowc__t", { text: q, title: q }),
                                        done || (i !== NEED_I && i !== PLAN_I)
                                            ? null
                                            : h("button.dp-link", {
                                                  type: "button",
                                                  "data-k": "open-" + i,
                                                  text: t("checklist.open"),
                                                  "aria-label": t("checklist.openLabel", {
                                                      question: q,
                                                  }),
                                                  onclick: function () {
                                                      openSection(i);
                                                  },
                                              }),
                                    ]);
                                });
                            else
                                rows = CHECKS.filter(c => c.kind === kind).map(function (c) {
                                    const text = checkText(c);
                                    return h(
                                        "label.dp-rowc" + (st.checks[c.id] ? ".is-done" : ""),
                                        null,
                                        [
                                            h("input.d-check", {
                                                type: "checkbox",
                                                "data-k": "check-" + c.id,
                                                checked: !!st.checks[c.id],
                                                onchange: function (e: Event) {
                                                    st.checks[c.id] = (
                                                        e.target as HTMLInputElement
                                                    ).checked;
                                                    paint();
                                                },
                                            }),
                                            h("span.dp-rowc__t", { text: text, title: text }),
                                        ]
                                    );
                                });
                            const done =
                                kind === "sections"
                                    ? st.status.filter(s => s === "approved").length
                                    : CHECKS.filter(c => c.kind === kind && st.checks[c.id]).length;
                            return h(
                                "div.dp-group" + (fresh ? ".d-fade" : ""),
                                { style: fresh ? "animation-delay:" + n++ * 70 + "ms" : null },
                                [
                                    h("h5.dp-h", null, [
                                        t("checklist.kinds." + kind),
                                        h("span", {
                                            text: t("checklist.doneOf", {
                                                done: done,
                                                total: rows.length,
                                            }),
                                        }),
                                    ]),
                                    h("div.dp-panel.dp-rows", null, rows),
                                    kind === "sections"
                                        ? h("p.d-muted.d-small", {
                                              style: "margin-top:4px",
                                              text: t("checklist.sectionTicks"),
                                          })
                                        : null,
                                ]
                            );
                        })
                    )
                );
            });
        }

        function reviewTab(list: Finding[], ready: number): void {
            const box = h("div.dp-review.dp-pad", { "data-part": "review", "aria-live": "polite" });
            const running = st.busy === "review-1" || st.busy === "review-2";
            const fresh = st.fresh === "review";
            const blockers = list.filter(f => f.sev === "blocker").length;
            box.appendChild(
                h("div.dp-panel.dp-score", null, [
                    h("div.d-row", { style: "flex-wrap:wrap;row-gap:2px" }, [
                        running
                            ? h("span.dp-status", {
                                  html: icon(
                                      "list-checks",
                                      st.busy === "review-1"
                                          ? t("review.checking")
                                          : t("review.reviewing")
                                  ),
                              })
                            : h("span.dp-headline", {
                                  text: t("review.headline", {
                                      readiness: ready,
                                      findings: list.length,
                                  }),
                              }),
                        !running && blockers
                            ? h("span.dp-blockers", {
                                  text: t("review.blockers", { count: blockers }),
                              })
                            : null,
                        h("span.d-grow"),
                        h("button.d-btn.d-btn--ghost", {
                            type: "button",
                            "data-k": "review-now",
                            disabled: running,
                            text: t("review.reviewNow"),
                            onclick: review,
                        }),
                    ]),
                    h(
                        "div.d-bar-track" + (fresh ? ".dp-grow" : ""),
                        {
                            role: "img",
                            "aria-label": t("review.readinessLabel", { readiness: ready }),
                        },
                        [h("i.d-bar-fill", { style: "width:" + (running ? 0 : ready) + "%" })]
                    ),
                    h("span.d-muted.d-small", { text: t("review.weights") }),
                ])
            );
            if (running)
                box.appendChild(h("div.dp-panel.dp-skelcard", null, skeleton([64, 82, 47])));
            else if (!list.length) box.appendChild(h("p.d-muted", { text: t("review.nothing") }));
            else
                box.appendChild(
                    h(
                        "div.dp-panel.dp-findings",
                        null,
                        list.map(function (f, n) {
                            const sec = f.sec;
                            return h(
                                "div.dp-finding" + (fresh ? ".d-fade" : ""),
                                {
                                    style: fresh
                                        ? "animation-delay:" + (150 + n * 110) + "ms"
                                        : null,
                                },
                                [
                                    h("span", null, [
                                        h("span.d-badge" + SEVERITY_BADGE[f.sev], {
                                            text: t("review.severity." + f.sev),
                                        }),
                                    ]),
                                    h("div", null, [
                                        h("div.dp-finding__m", { text: f.msg }),
                                        f.tip ? h("div.d-muted.d-small", { text: f.tip }) : null,
                                    ]),
                                    sec != null
                                        ? h("button.dp-link.d-small", {
                                              type: "button",
                                              "data-k": "goto-" + sec,
                                              text: t("review.goTo"),
                                              onclick: function () {
                                                  openSection(sec);
                                              },
                                          })
                                        : h("span"),
                                ]
                            );
                        })
                    )
                );
            main.appendChild(box);
        }

        function request(): void {
            const modes: ("paste" | "link" | "sources")[] = ["paste", "link", "sources"];
            const f = funder();
            const given =
                st.reqMode === "paste"
                    ? null
                    : st.reqMode === "link"
                      ? h("div.d-col", { style: "gap:4px" }, [
                            h("input.d-input", {
                                type: "url",
                                "data-k": "req-url",
                                "aria-label": t("request.urlLabel"),
                                value:
                                    "https://grants.example.com/" +
                                    f.name.toLowerCase().replace(/\s+/g, "-"),
                            }),
                            h("span.d-muted.d-small", { text: t("request.urlHint") }),
                        ])
                      : h("div.d-row", null, [
                            h("span.d-chip", {
                                html:
                                    icon("file-text", null, 11) +
                                    "<span class='d-trunc'>" +
                                    esc(f.name) +
                                    " call.pdf</span>",
                            }),
                            h("span.d-muted.d-small.d-trunc", { text: t("request.inSources") }),
                        ]);
            main.appendChild(
                h("div.dp-panel.dp-request", null, [
                    h("div.d-row", { style: "flex-wrap:wrap" }, [
                        h("h4.dp-h", { text: t("request.title") }),
                        h("span.d-grow"),
                        h(
                            "div.d-seg",
                            { role: "group", "aria-label": t("request.modesLabel") },
                            modes.map(function (m) {
                                return h("button", {
                                    type: "button",
                                    "data-k": "req-" + m,
                                    "aria-pressed": st.reqMode === m ? "true" : "false",
                                    text: t("request.modes." + m),
                                    onclick: function () {
                                        st.reqMode = m;
                                        paint();
                                    },
                                });
                            })
                        ),
                    ]),
                    given,
                    h("div.dp-reqtext", {
                        text: t("request.text", {
                            title: f.name,
                            min: f.min,
                            max: f.max,
                            by: by(),
                        }),
                    }),
                    h("div.d-row", { style: "flex-wrap:wrap" }, [
                        h("button.d-btn.d-btn--primary", {
                            type: "button",
                            "data-k": "read",
                            text: t("request.start"),
                            onclick: readRequest,
                        }),
                        h("span.d-muted.d-small", { text: t("request.startNote") }),
                    ]),
                ])
            );
        }

        function preview(): void {
            const f = funder();
            const saved = Object.keys(st.saved)
                .map(Number)
                .sort((a, b) => a - b);
            const doc = h(
                "div.dp-panel.dp-doc",
                { tabindex: "0", "aria-label": t("preview.label") },
                [
                    h("h4", { text: f.name }),
                    h("p.d-small", {
                        text:
                            "Acme Reads · " +
                            t("preview.written", {
                                written: SECTIONS.length - emptyCount(),
                                total: SECTIONS.length,
                            }),
                    }),
                ]
            );
            SECTIONS.forEach(function (_, i) {
                doc.appendChild(
                    h("div", null, [
                        h("h5", { text: question(i) }),
                        statusOf(i) === "empty"
                            ? h("p.d-muted", { text: t("write.empty") })
                            : h("p", null, cited(draftOf(i))),
                    ])
                );
            });
            const exporting = st.busy === "export";
            const card = h("div.dp-panel.dp-score" + (st.fresh === "export" ? ".d-fade" : ""), {
                "aria-live": "polite",
            });
            if (st.exported) {
                card.appendChild(
                    h("div.dp-done", {
                        html:
                            LSIcon("circle-check", 15) +
                            "<span>" +
                            esc(t("preview.exported")) +
                            "</span>",
                    })
                );
                card.appendChild(
                    h("div.d-row", { style: "flex-wrap:wrap" }, [
                        h("button.d-btn", {
                            type: "button",
                            "data-k": "copy-md",
                            html: icon("copy", t("preview.copy")),
                            onclick: copied,
                        }),
                        h("button.d-btn.d-btn--ghost", {
                            type: "button",
                            "data-k": "in-sources",
                            html:
                                "<span>" +
                                esc(t("preview.inSources")) +
                                "</span>" +
                                LSIcon("arrow-up-right", 12),
                            onclick: function () {
                                if (opts.go) opts.go("knowledge");
                                else R.toast(t("preview.inSourcesNote"));
                            },
                        }),
                    ])
                );
            } else {
                card.appendChild(
                    h("span.d-muted.d-small", {
                        text: exporting ? t("preview.exporting") : t("preview.exportNote"),
                    })
                );
                card.appendChild(
                    h("div.d-row", { style: "flex-wrap:wrap" }, [
                        h("button.d-btn.d-btn--primary", {
                            type: "button",
                            "data-k": "export",
                            disabled: exporting,
                            text: t("application.exportToSources"),
                            onclick: exportToSources,
                        }),
                        h("button.d-btn", {
                            type: "button",
                            "data-k": "copy-md",
                            html: icon("copy", t("preview.copy")),
                            onclick: copied,
                        }),
                    ])
                );
            }
            main.appendChild(
                h("div.dp-preview", null, [
                    doc,
                    h("div.dp-export.dp-pad", { "data-part": "export" }, [
                        card,
                        h(
                            "div.dp-panel.dp-lib",
                            null,
                            [
                                h("div.dp-libhead", null, [
                                    h("h4.dp-h", { text: t("preview.library") }),
                                    h("div.d-muted.d-small", {
                                        text: t("library.sub", { count: saved.length }),
                                    }),
                                ]),
                            ].concat(
                                saved.map(function (i) {
                                    const q = question(i);
                                    return h("div.dp-ans", null, [
                                        h("span.d-grow.d-trunc", { text: q, title: q }),
                                        h("span.d-badge.d-badge--ok", {
                                            html: icon("check", t("write.status.approved"), 11),
                                        }),
                                    ]);
                                })
                            )
                        ),
                    ]),
                ])
            );
        }
        function copied(): void {
            R.toast(t("preview.copyNote"));
        }

        function paint(): void {
            const active = document.activeElement;
            const key = active && root.contains(active) ? active.getAttribute("data-k") : null;
            const tab = SCREENS.indexOf(st.screen);
            frame.setTab(tab);
            tabButtons.forEach(function (b, i) {
                if (i === tab) b.setAttribute("aria-current", "page");
                else b.removeAttribute("aria-current");
            });
            main.textContent = "";
            main.appendChild(nav());
            if (st.screen === "home") home();
            else if (st.screen === "app") app();
            else if (st.screen === "funders") funders();
            else if (st.screen === "profile") profile();
            else library();
            D.focus(root, PARTS[st.step]);
            if (key) {
                const again = root.querySelector<HTMLElement>('[data-k="' + key + '"]');
                if (again) again.focus({ preventScroll: true });
            }
        }

        function setStep(i: number, o?: StepOptions): void {
            const now = still || !!o?.instant;
            tl.cancel();
            reset(i === 5);
            st.step = i;
            st.screen = i === 0 ? "profile" : i === 1 ? "funders" : "app";
            st.tab =
                (["write", "write", "checklist", "write", "review", "preview"] as const)[i] ??
                "write";
            if (now) {
                // A review that has run leaves the application In review, as in the app.
                if (i === 4) st.appStatus = "in_review";
                paint();
                return;
            }
            if (i === 1) findFunders();
            else if (i === 2) readRequest();
            else if (i === 3) draftSection(NEED_I);
            else if (i === 4) review();
            else if (i === 5) exportToSources();
            else paint();
        }

        // Close the rewrite menu when a click lands anywhere else in the sample.
        function away(e: Event): void {
            const target = e.target as Element | null;
            if (st.menu && !target?.closest(".dp-actions")) {
                st.menu = false;
                paint();
            }
        }
        root.addEventListener("click", away);

        reset(false);
        st.step = 3;
        st.screen = "app";
        st.tab = "write";
        paint();
        return {
            setStep: setStep,
            destroy: function () {
                tl.cancel();
                root.removeEventListener("click", away);
            },
        };
    },
};

export default sample;
