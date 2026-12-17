/*
 * Growth sample: Prospects finds the companies that fit and runs the deals;
 * Brand (a beta app) drafts, checks and schedules the post.
 * Steps match the Growth journey:
 * 0 segment · 1 companies · 2 deals · 3 compose · 4 claims · 5 publish.
 * Acme here sells bookkeeping and payroll to independent restaurants. Every
 * business and person is invented.
 *
 * Words come from src/messages/<locale>/samples/growth.json through opts.t.
 * Names of companies and people, websites, emails, file names and numbers
 * stay here; reasons, quotes, roles, places, next steps and posts are in the
 * catalogue (co.<id>.*, posts.*).
 */
import { LSIcon } from "./icons";
import { D, R, type Sample, type StepOptions } from "./runtime";

const h = R.h;
const esc = R.esc;
const toast = R.toast;

D.css(
    "growth",
    [
        ".dr-main{flex:1;min-width:0;display:flex;flex-direction:column}",
        ".dr-top{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:7px 14px;border-bottom:1px solid var(--line-2)}",
        ".dr-tabs{display:flex;flex-wrap:wrap;gap:2px;min-width:0}",
        ".dr-tab{display:inline-flex;align-items:baseline;gap:6px;padding:3px 9px;border-radius:var(--r-sm);color:var(--ink-3);font-size:12.5px;white-space:nowrap}",
        ".dr-tab:hover{color:var(--ink)}",
        ".dr-tab[aria-current]{background:var(--panel-2);color:var(--ink);box-shadow:inset 0 0 0 1px var(--line)}",
        ".dr-tab i{font-style:normal;font-family:var(--font-mono);font-size:10.5px;color:var(--ink-3)}",
        ".dr-screen{flex:1;min-width:0;display:flex;flex-direction:column;position:relative}",
        ".dr-pane{flex:1;min-width:0;display:flex;flex-direction:column;gap:10px;padding:12px 14px 16px}",
        ".dr-head{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px}",
        ".dr-head .dr-grow{flex:1}",
        ".dr-title{font-size:16px;line-height:1.25;font-weight:600;letter-spacing:-0.01em;color:var(--ink)}",
        ".dr-title em{font-style:normal;color:var(--accent-ink)}",
        ".dr-acts{display:flex;flex-wrap:wrap;align-items:center;gap:6px}",
        ".dr-head>.dr-acts,.dr-line>.dr-acts{margin-left:auto}",
        ".dr-vcount{font-style:normal;margin-left:6px;font-size:11px;color:var(--ink-3);font-variant-numeric:tabular-nums}",
        ".dr-panel{border:1px solid var(--line);border-radius:var(--r-md);background:var(--panel);min-width:0}",
        ".d-root .dr-panel[data-part]{border-radius:var(--r-md)}",
        ".dr-h{margin:0;font-size:12.5px;font-weight:600;color:var(--ink);text-align:left}",
        /* fit, stage and email confidence: a word first, colour second */
        ".dr-fit{display:inline-grid;grid-template-columns:40px auto;align-items:center;gap:6px;flex-shrink:0}",
        ".dr-fit__t{display:block;height:6px;border-radius:var(--r-full);background:var(--line);overflow:hidden}",
        ".dr-fit__t i{display:block;height:100%;border-radius:inherit;background:var(--ink-2)}",
        ".dr-fit.is-high .dr-fit__t i{background:var(--accent)}",
        ".dr-fit b{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--ink);white-space:nowrap}",
        ".dr-out{display:inline-flex;align-items:center;padding:0 6px;border:1px solid var(--line);border-radius:4px;font-size:11px;font-weight:500;line-height:17px;color:var(--ink-3);white-space:nowrap;flex-shrink:0}",
        ".dr-stage{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ink-2);white-space:nowrap;flex-shrink:0}",
        ".dr-stage i{width:7px;height:7px;border-radius:50%;background:var(--ink-4)}",
        ".dr-stage.is-info i{background:var(--info)}",
        ".dr-stage.is-active i{background:var(--accent)}",
        ".dr-stage.is-won i{background:var(--ok)}",
        ".dr-stage.is-lost i{background:var(--danger)}",
        ".dr-mail{display:inline-flex;align-items:center;height:17px;padding:0 6px;border-radius:4px;font-size:10.5px;line-height:1;white-space:nowrap;flex-shrink:0;border:1px solid var(--line);color:var(--ink-2)}",
        ".dr-mail.is-verified{border-color:transparent;background:var(--ok-soft);color:var(--ok-ink)}",
        ".dr-mail.is-guess{border-color:transparent;background:var(--warn-soft);color:var(--warn-ink)}",
        ".dr-mono{font-family:var(--font-mono);font-size:11px;color:var(--ink-3)}",
        ".dr-link{color:var(--accent-ink)}",
        ".dr-link:hover{text-decoration:underline}",
        /* segment */
        ".dr-setup{align-self:center;width:100%;max-width:580px;margin:auto 0;padding:14px 16px 16px;display:flex;flex-direction:column;gap:10px}",
        ".dr-setup>.d-seg{display:flex}",
        ".dr-setup>.d-seg button{flex:1;text-align:center}",
        ".dr-fld{display:flex;flex-direction:column;gap:3px;min-width:0}",
        ".dr-fld>span{font-size:12px;font-weight:500;color:var(--ink-2)}",
        ".dr-fld small{font-size:11.5px;color:var(--ink-3)}",
        ".dr-fld textarea{resize:none;line-height:1.45;font-family:inherit}",
        ".dr-submit{display:flex;justify-content:flex-end}",
        /* companies: cards with each company's picture */
        ".dr-grid{flex:1 1 360px;min-height:0;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(176px,1fr));grid-auto-rows:max-content;align-content:start;gap:10px;padding:10px}",
        ".dr-card{display:flex;flex-direction:column;min-width:0;border:1px solid var(--line);border-radius:var(--r-md);background:var(--panel);overflow:hidden}",
        ".dr-card.is-picked{box-shadow:0 0 0 2px var(--accent)}",
        ".dr-t0{--c:var(--accent)}",
        ".dr-t1{--c:var(--info)}",
        ".dr-t2{--c:var(--ok)}",
        ".dr-t3{--c:var(--warn)}",
        ".dr-t4{--c:var(--hue-magenta)}",
        ".dr-t5{--c:var(--hue-teal)}",
        ".dr-pic{position:relative;height:58px;display:grid;place-items:center;background:color-mix(in oklab,var(--c) 20%,var(--panel));color:color-mix(in oklab,var(--c) 62%,var(--ink));font-size:20px;font-weight:600;letter-spacing:-0.02em}",
        ".dr-pic .d-check{position:absolute;top:7px;left:7px;opacity:.6}",
        ".dr-card:hover .dr-pic .d-check,.dr-pic .d-check:checked,.dr-pic .d-check:focus-visible{opacity:1}",
        ".dr-new{padding:0 6px;border-radius:4px;background:var(--accent-soft);color:var(--accent-ink);font-size:10.5px;font-weight:500;flex-shrink:0}",
        ".dr-pic .dr-new{position:absolute;top:6px;right:6px;background:var(--panel)}",
        ".dr-cbody{flex:1;display:flex;flex-direction:column;gap:4px;padding:8px 10px 9px;min-width:0}",
        ".dr-name{display:block;max-width:100%;font-weight:600;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}",
        ".dr-name:hover{text-decoration:underline}",
        ".dr-meta{font-size:11px;color:var(--ink-3)}",
        ".dr-why{font-size:12px;line-height:1.4;color:var(--ink-2);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}",
        ".dr-cfoot{margin-top:auto;padding-top:3px;display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px}",
        ".dr-ppl{margin-left:auto;display:inline-flex;align-items:center;gap:3px;font-size:11.5px;color:var(--ink-3)}",
        ".dr-skel{display:flex;flex-direction:column;gap:9px;padding:0 0 12px}",
        ".dr-skel .dr-pic{background:var(--bg-sunk)}",
        ".dr-skel .d-skel{margin:0 10px}",
        ".dr-bulk{position:sticky;bottom:0;grid-column:1/-1;justify-self:center;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px;padding:6px 8px;background:var(--panel);border:1px solid var(--line);border-radius:var(--r-md);box-shadow:var(--shadow-3);font-size:12px;z-index:2}",
        ".dr-bulk b{font-weight:600;margin-right:2px}",
        /* a company, as its own page */
        ".dr-crumb{display:flex;align-items:center;gap:6px;min-width:0;font-size:12px;color:var(--ink-3)}",
        ".dr-crumb button:hover{color:var(--ink)}",
        ".dr-cohead{display:flex;flex-wrap:wrap;align-items:flex-start;gap:8px 12px;padding-bottom:10px;border-bottom:1px solid var(--line)}",
        ".dr-cohead .dr-acts{margin-left:auto;position:relative}",
        ".dr-cometa{display:flex;flex-wrap:wrap;align-items:center;gap:3px 12px;margin-top:3px;font-size:12px;color:var(--ink-2)}",
        ".dr-stagebtn{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 9px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--panel);font-size:12px;font-weight:500}",
        ".dr-stagebtn:hover{background:var(--panel-2)}",
        ".dr-menu{position:absolute;top:calc(100% + 4px);right:0;z-index:6;width:min(270px,calc(100vw - 48px));padding:4px;background:var(--panel);border:1px solid var(--line);border-radius:var(--r-md);box-shadow:var(--shadow-3)}",
        ".dr-menu>.d-label{display:block;padding:4px 8px}",
        ".dr-mi{display:flex;align-items:center;gap:8px;width:100%;padding:5px 8px;border-radius:var(--r-sm);font-size:12px;text-align:left}",
        ".dr-mi:not([disabled]):hover{background:var(--panel-2)}",
        ".dr-mi[disabled]{cursor:default}",
        ".dr-mi[disabled] .dr-stage{opacity:.5}",
        ".dr-mi small{margin-left:auto;font-size:10.5px;line-height:1.3;color:var(--ink-3);text-align:right}",
        ".dr-msep{height:1px;margin:4px 0;background:var(--line-2)}",
        ".dr-cols{display:grid;grid-template-columns:minmax(0,1fr) 205px;gap:14px;align-items:start}",
        ".dr-claims{display:flex;flex-direction:column;gap:4px;padding-left:16px;list-style:disc;font-size:12.5px;color:var(--ink-2)}",
        ".dr-cite{font-family:var(--font-mono);font-size:10px;color:var(--accent-ink);vertical-align:super;margin-left:2px}",
        ".dr-ev{display:grid;grid-template-columns:auto minmax(0,1fr);gap:1px 8px;padding:5px 10px 6px;font-size:12px}",
        ".dr-ev+.dr-ev{border-top:1px solid var(--line-2)}",
        ".dr-ev>b{grid-row:span 2;font-family:var(--font-mono);font-size:10.5px;font-weight:500;color:var(--accent-ink)}",
        ".dr-ev p{color:var(--ink-2)}",
        ".dr-side{display:flex;flex-direction:column;gap:8px;min-width:0}",
        ".dr-box{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:1px solid var(--line);border-radius:var(--r-md);background:var(--panel)}",
        ".dr-box>.dr-h{font-size:11.5px;font-weight:500;color:var(--ink-3)}",
        ".dr-person{display:grid;grid-template-columns:22px minmax(0,1fr) auto;align-items:center;gap:7px;font-size:12px}",
        ".dr-strong{color:var(--ink);font-weight:500}",
        ".dr-whyp{color:var(--ink-2)}",
        ".dr-fine{font-size:11px}",
        ".dr-empty{display:flex;flex-direction:column;gap:4px;padding:14px;border:1px dashed var(--line);border-radius:var(--r-md);font-size:12px;color:var(--ink-3)}",
        ".dr-empty b{font-size:13px;font-weight:600;color:var(--ink)}",
        ".dr-fitrow{display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px;font-size:12px}",
        ".dr-warn{color:var(--warn-ink)}",
        ".dr-chip{display:inline-flex;align-self:flex-start;align-items:center;height:18px;padding:0 7px;border:1px solid var(--line);border-radius:var(--r-full);font-size:11px;color:var(--ink-3)}",
        /* deals */
        ".dr-board{flex:1 1 346px;min-height:0;display:grid;grid-auto-flow:column;grid-auto-columns:minmax(166px,1fr);grid-template-rows:minmax(0,1fr);gap:8px;overflow-x:auto;padding-bottom:2px}",
        ".dr-colm{display:flex;flex-direction:column;min-height:0;min-width:0;border:1px solid var(--line);border-radius:var(--r-md);background:var(--bg-2)}",
        ".dr-colm header{display:flex;align-items:center;justify-content:space-between;padding:7px 10px 6px;font-size:12px;font-weight:600;color:var(--ink)}",
        ".dr-colm header span{font-family:var(--font-mono);font-size:11px;font-weight:400;color:var(--ink-3)}",
        ".dr-cards{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:6px;padding:0 6px 6px}",
        ".dr-deal{display:flex;flex-direction:column;gap:4px;padding:7px 9px 8px;min-width:0;flex-shrink:0;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--panel)}",
        ".dr-deal.is-stale{border-left:2px solid var(--warn)}",
        ".dr-deal.is-moved{border-color:var(--accent)}",
        ".dr-deal .dr-name{font-size:12.5px;width:100%}",
        ".dr-next{font-size:11.5px;color:var(--ink-3)}",
        ".dr-next.is-stale{color:var(--warn-ink)}",
        ".dr-dfoot{display:flex;align-items:center;gap:6px;min-width:0}",
        ".dr-dfoot .d-avatar{width:18px;height:18px;font-size:8.5px;margin-left:auto}",
        ".dr-none{padding:18px 4px;text-align:center;font-size:11.5px;color:var(--ink-4)}",
        ".dr-leads{color:inherit;text-decoration:underline;text-underline-offset:2px}",
        ".dr-leads:hover{color:var(--ink)}",
        /* brand */
        ".dr-brand{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:12px;align-items:start}",
        ".dr-composer{display:flex;flex-direction:column;gap:9px;padding:10px 12px 12px}",
        ".dr-line{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;min-width:0}",
        ".dr-line .d-seg{flex-wrap:wrap;max-width:100%}",
        ".dr-prompt{display:block;resize:none;line-height:1.45;font-family:inherit}",
        ".dr-count{margin-left:auto;font-family:var(--font-mono);font-size:11px;color:var(--ink-3);font-variant-numeric:tabular-nums}",
        ".dr-post{display:flex;flex-direction:column;gap:7px;padding:10px 12px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--bg-2)}",
        ".dr-post p{font-size:13px;line-height:1.5;color:var(--ink)}",
        ".dr-post--busy{gap:11px;padding:16px 12px}",
        ".dr-flag{background:var(--danger-soft);color:var(--danger-ink);border-radius:3px;padding:1px 2px}",
        ".dr-acc{overflow:hidden}",
        ".dr-acc__head{display:flex;align-items:center;gap:8px;width:100%;padding:8px 12px;min-width:0;text-align:left}",
        ".dr-acc__head:hover{background:var(--panel-2)}",
        ".dr-acc__txt{flex:1;min-width:0;display:flex;flex-wrap:wrap;align-items:center;gap:2px 10px}",
        ".dr-acc__sum{margin-left:auto;font-size:11.5px;color:var(--ink-3);white-space:nowrap}",
        ".dr-acc__lead{display:inline-flex;flex-shrink:0;align-self:flex-start;margin-top:1px;color:var(--ink-3)}",
        ".dr-acc__lead.is-bad{color:var(--danger)}",
        ".dr-acc__lead.is-ok{color:var(--ok)}",
        ".dr-acc__body{display:flex;flex-direction:column;gap:8px;padding:2px 12px 12px}",
        ".dr-claim{display:grid;grid-template-columns:15px minmax(0,1fr);gap:1px 8px;font-size:12.5px;color:var(--ink)}",
        ".dr-claim svg{margin-top:3px;color:var(--ok)}",
        ".dr-claim.is-bad svg{color:var(--danger)}",
        ".dr-claim small{grid-column:2;font-size:11.5px;color:var(--ink-3)}",
        ".dr-claim.is-bad small{color:var(--danger-ink)}",
        ".dr-gate{display:flex;flex-direction:column;gap:7px;padding:8px 10px;border-radius:var(--r-sm);background:var(--danger-soft);color:var(--danger-ink);font-size:12px;font-weight:500}",
        ".dr-gate .d-row{flex-wrap:wrap}",
        ".dr-radios{display:flex;flex-wrap:wrap;gap:5px 14px;font-size:12.5px;color:var(--ink)}",
        ".dr-radios label{display:inline-flex;align-items:center;gap:6px;cursor:pointer;white-space:nowrap}",
        ".dr-radios input{accent-color:var(--accent);margin:0}",
        ".dr-when{width:auto;max-width:100%;align-self:flex-start}",
        ".dr-week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}",
        ".dr-day{display:flex;flex-direction:column;gap:3px;min-height:52px;padding:4px 3px 5px;border:1px solid var(--line-2);border-radius:var(--r-sm);font-size:10.5px;color:var(--ink-3);min-width:0;overflow:hidden}",
        ".dr-day b{font-weight:500;color:var(--ink-2)}",
        ".dr-day.is-today{border-color:var(--ink-4)}",
        ".dr-slot{padding:2px 0;border-radius:4px;background:var(--accent-soft);color:var(--accent-ink);font-size:9.5px;font-weight:600;letter-spacing:-0.01em;text-align:center;white-space:nowrap;overflow:hidden}",
        ".dr-slot.is-planned{background:transparent;box-shadow:inset 0 0 0 1px var(--accent);font-weight:500}",
        ".dr-block{font-size:11.5px;color:var(--danger-ink)}",
        "@container demo (max-width:760px){.dr-meta .dr-dom{display:none}}",
        "@container demo (max-width:640px){.dr-line .d-seg button{padding:3px 7px}.dr-cols{grid-template-columns:minmax(0,1fr)}}",
        "@container demo (max-width:560px){",
        ".dr-pane{padding:10px 12px 14px}",
        ".dr-top{padding:7px 12px}",
        ".dr-brand{grid-template-columns:minmax(0,1fr)}",
        ".dr-grid{flex-basis:430px;grid-template-columns:repeat(auto-fill,minmax(150px,1fr))}",
        ".dr-cohead .dr-acts{margin-left:0}",
        ".dr-menu{left:0;right:auto}",
        "}",
    ].join("")
);

/* ── Sample data ── */
type Stage =
    | "lead"
    | "qualified"
    | "contacted"
    | "meeting"
    | "proposal"
    | "negotiating"
    | "won"
    | "lost"
    | "nurture";
/** The funnel in order; Not a fit and Nurture are side exits. */
const FUNNEL: Stage[] = [
    "lead",
    "qualified",
    "contacted",
    "meeting",
    "proposal",
    "negotiating",
    "won",
];
const EXITS: Stage[] = ["lost", "nurture"];
/** As in the app, the Deals board is every stage of the funnel except Lead: a lead stays in Companies until it is qualified. */
const BOARD: Stage[] = FUNNEL.slice(1);
/** Which moves the app allows from each stage (pipelines/src/distribution/stages.ts). */
const ALLOWED: Record<Stage, Stage[]> = {
    lead: ["qualified", "contacted", "lost", "nurture"],
    qualified: ["contacted", "lead", "lost", "nurture"],
    contacted: ["meeting", "qualified", "lost", "nurture"],
    meeting: ["proposal", "contacted", "lost", "nurture"],
    proposal: ["negotiating", "won", "meeting", "lost", "nurture"],
    negotiating: ["won", "proposal", "lost", "nurture"],
    won: ["nurture", "negotiating"],
    lost: ["lead", "qualified"],
    nurture: ["lead", "contacted", "meeting", "proposal", "won"],
};
function tone(stage: Stage): string {
    if (stage === "qualified") return ".is-info";
    if (stage === "won") return ".is-won";
    if (stage === "lost") return ".is-lost";
    if (stage === "lead" || stage === "nurture") return "";
    return ".is-active";
}
type Mail = "verified" | "found" | "generic" | "guess";

/**
 * A company found for the segment. `ev` is what its profile cites: the page's
 * path, then its title and quote at co.<id>.ev<n>t / ev<n>q. `fits` is how many
 * reasons it has at co.<id>.fit<n>. A shared inbox has no person: `inbox` is its
 * address's first part.
 */
interface Company {
    id: string;
    name: string;
    host: string;
    fit: number;
    stage: Stage;
    isNew?: boolean;
    ruledOut?: boolean;
    /** Below the fit threshold, so the run did not profile it or look up its people. */
    unprofiled?: boolean;
    pic: number;
    size: string;
    ev: string[];
    fits: number;
    who: string | null;
    inbox?: string;
    mail: Mail;
    next?: boolean;
    stale?: number;
    owner?: "JD" | "DW";
}
const COMPANIES: Company[] = [
    {
        id: "lantern",
        name: "Lantern Street Café",
        host: "lanternstreet.example.com",
        fit: 90,
        stage: "won",
        pic: 3,
        size: "11–50",
        ev: ["/news"],
        fits: 2,
        who: "Hugo Petit",
        mail: "verified",
        next: true,
        owner: "JD",
    },
    {
        id: "copper",
        name: "Copperwhisk Kitchen",
        host: "copperwhisk.example.com",
        fit: 88,
        stage: "lead",
        isNew: true,
        pic: 0,
        size: "11–50",
        ev: ["/jobs", "/about"],
        fits: 2,
        who: "Rosa Delgado",
        mail: "found",
    },
    {
        id: "fig",
        name: "Fig & Anchor",
        host: "figandanchor.example.com",
        fit: 84,
        stage: "qualified",
        pic: 4,
        size: "11–50",
        ev: ["/journal", "/team"],
        fits: 2,
        who: "Lionel Abreu",
        mail: "guess",
        next: true,
    },
    {
        id: "gulls",
        name: "Three Gulls Kitchen",
        host: "threegulls.example.com",
        fit: 83,
        stage: "meeting",
        pic: 1,
        size: "11–50",
        ev: ["/work"],
        fits: 2,
        who: "Odalys Ferrer",
        mail: "verified",
        next: true,
        owner: "JD",
    },
    {
        id: "marigold",
        name: "Marigold & Rye",
        host: "marigoldandrye.example.com",
        fit: 81,
        stage: "lead",
        isNew: true,
        pic: 5,
        size: "11–50",
        ev: ["/about", "/jobs"],
        fits: 2,
        who: "Anneke Brandt",
        mail: "verified",
    },
    {
        id: "secondproof",
        name: "Second Proof Bakery",
        host: "secondproof.example.com",
        fit: 79,
        stage: "contacted",
        pic: 2,
        size: "11–50",
        ev: ["/jobs"],
        fits: 2,
        who: "Tamsin Yeo",
        mail: "found",
        next: true,
        owner: "JD",
    },
    {
        id: "plum",
        name: "Plumwhistle Café",
        host: "plumwhistle.example.com",
        fit: 77,
        stage: "proposal",
        pic: 4,
        size: "1–10",
        ev: ["/about"],
        fits: 1,
        who: "Marek Lindqvist",
        mail: "verified",
        next: true,
        owner: "DW",
    },
    {
        id: "tinkettle",
        name: "Tin Kettle Coffee",
        host: "tinkettle.example.com",
        fit: 76,
        stage: "lead",
        isNew: true,
        pic: 3,
        size: "11–50",
        ev: ["/jobs/shift-lead", "/locations"],
        fits: 2,
        who: null,
        inbox: "hello",
        mail: "generic",
    },
    {
        id: "thimble",
        name: "Thimbleberry Pantry",
        host: "thimbleberry.example.com",
        fit: 74,
        stage: "negotiating",
        pic: 2,
        size: "11–50",
        ev: ["/story"],
        fits: 1,
        who: "Bea Santoro",
        mail: "found",
        next: true,
        owner: "DW",
    },
    {
        id: "brothwick",
        name: "Brothwick Noodle Bar",
        host: "brothwick.example.com",
        fit: 72,
        stage: "lead",
        pic: 1,
        size: "11–50",
        ev: ["/news", "/join"],
        fits: 2,
        who: "Jun Takeda",
        mail: "guess",
    },
    {
        id: "brindle",
        name: "Brindle & Bay",
        host: "brindleandbay.example.com",
        fit: 71,
        stage: "contacted",
        stale: 9,
        pic: 5,
        size: "11–50",
        ev: ["/summer"],
        fits: 1,
        who: null,
        inbox: "hello",
        mail: "generic",
        owner: "DW",
    },
    {
        id: "saltbox",
        name: "Saltbox Supply Co.",
        host: "saltboxsupply.example.com",
        fit: 0,
        stage: "lead",
        isNew: true,
        ruledOut: true,
        unprofiled: true,
        pic: 0,
        size: "51–200",
        ev: ["/wholesale"],
        fits: 0,
        who: null,
        inbox: "orders",
        mail: "generic",
    },
];
const OWNERS: Record<"JD" | "DW", string | null> = { JD: null, DW: "Dana Whitfield" };

type Tone = "conversational" | "formal" | "technical" | "bold";
const TONES: Tone[] = ["conversational", "formal", "technical", "bold"];
/** What the claim check found: each claim's text is claims.c<n>; the document that states it, or none. */
const CLAIMS: { doc: string | null }[] = [
    { doc: "Release notes, November.md" },
    { doc: "Payroll guide.pdf" },
    { doc: null },
];
type Net = "linkedin" | "bluesky";
const NETWORKS: Record<Net, { name: string; limit: number; kind: "page" | "account" }> = {
    linkedin: { name: "LinkedIn", limit: 3000, kind: "page" },
    bluesky: { name: "Bluesky", limit: 300, kind: "account" },
};
type When = "later" | "now" | "draft";
const WHENS: When[] = ["later", "now", "draft"];
const TODAY = "2026-11-24";
const PARTS = ["segment", "companies", "deals", "compose", "claims", "publish"];
type Area = "prospects" | "brand";
type Screen = "home" | "companies" | "deals" | "compose";
const SCREENS: Record<Area, Screen[]> = {
    prospects: ["home", "companies", "deals"],
    brand: ["compose"],
};
let mounts = 0;

function icon(name: string, label?: string, size = 13): string {
    return LSIcon(name, size) + (label ? "<span>" + esc(label) + "</span>" : "");
}
function initials(name: string): string {
    return name
        .split(/[\s.&_-]+/)
        .filter(Boolean)
        .slice(0, 2)
        .map(w => w.charAt(0).toUpperCase())
        .join("");
}
/** The UTC day number of a yyyy-mm-dd date, to do week arithmetic without time zones. */
function dayNo(iso: string): number {
    const [y, m, d] = iso.split("-").map(Number);
    return Math.round(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) / 864e5);
}

const sample: Sample = {
    steps: 6,
    mount(root, opts) {
        const t = opts.t;
        const still = opts.reduced;
        /** Dates in the page's language; English pages write them the British way, as the site does. */
        const dateLocale = opts.locale === "en" ? "en-GB" : opts.locale;
        const tl = D.timeline();
        let refocus: string | null = null;
        const radios = "dr-when-" + String(++mounts); // radio groups must not be shared between two samples on a page
        const frame = D.frame(root, { icon: "mark:growth", title: t("app.title") });
        const main = h("div.dr-main");
        frame.body.appendChild(main);

        const st = {
            step: 1,
            area: "prospects" as Area,
            screen: "companies" as Screen,
            last: "companies" as Screen,
            intent: "partners" as "partners" | "companies",
            who: "",
            where: "",
            what: "",
            describe: "",
            stage: {} as Record<string, Stage>,
            moved: null as string | null,
            open: null as string | null,
            menu: false,
            picked: [] as string[],
            view: "all" as "all" | "new",
            net: "linkedin" as Net,
            prompt: "",
            tone: "conversational" as Tone,
            edited: false,
            anyway: false,
            checked: CLAIMS.length,
            panel: "claims" as "claims" | "publish",
            when: "later" as When,
            at: "2026-11-26T09:30",
            done: false,
            busy: null as "run" | "draft" | "check" | "publish" | null,
            fresh: null as "companies" | "post" | "slot" | "deal" | null,
        };

        function reset(): void {
            st.area = "prospects";
            st.screen = "companies";
            st.last = "companies";
            st.intent = "partners";
            st.who = t("seg.whoValue");
            st.where = t("seg.whereValue");
            st.what = t("seg.whatValue");
            st.describe = t("seg.describeValue");
            st.stage = {};
            st.moved = null;
            st.open = null;
            st.menu = false;
            st.picked = [];
            st.view = "all";
            st.net = "linkedin";
            st.prompt = "";
            st.tone = "conversational";
            st.edited = false; // the unbacked claim was cut from the post
            st.anyway = false; // "Post anyway" was chosen
            st.checked = CLAIMS.length; // how many claims the check has reached
            st.panel = "claims"; // which side panel is unfolded
            st.when = "later";
            st.at = "2026-11-26T09:30";
            st.done = false; // published, scheduled or saved
            st.busy = null;
            st.fresh = null;
        }
        function co(c: Company, key: string): string {
            return t("co." + c.id + "." + key);
        }
        function stageOf(c: Company): Stage {
            return st.stage[c.id] ?? c.stage;
        }
        function inStage(stage: Stage): Company[] {
            return COMPANIES.filter(c => stageOf(c) === stage);
        }
        function leads(): number {
            return inStage("lead").length;
        }
        function find(id: string | null): Company | undefined {
            return COMPANIES.find(c => c.id === id);
        }
        function postParts(): [string, string, string] {
            return [
                t("posts." + st.tone + ".a"),
                t("posts." + st.tone + ".b"),
                t("posts." + st.tone + ".c"),
            ];
        }
        function postText(): string {
            const [a, b, c] = postParts();
            return a + (st.edited ? "" : b) + c;
        }
        function blocked(): boolean {
            return !st.edited && !st.anyway;
        }

        /** A company's fit: in a list, a ruled-out company shows the mark; its page shows the meter at 0. */
        function fit(c: Company, label?: boolean): HTMLElement {
            if (c.ruledOut && !label)
                return h("span.dr-out", {
                    title: co(c, "ruledOut"),
                    text: t("companies.ruledOut"),
                });
            const words = t("fit.label", { value: c.fit });
            return h(
                "span.dr-fit" + (c.fit >= 70 ? ".is-high" : ""),
                { role: "img", title: words, "aria-label": words },
                [
                    h("span.dr-fit__t", null, [h("i", { style: "width:" + String(c.fit) + "%" })]),
                    h("b", { text: label ? t("fit.labelled", { value: c.fit }) : String(c.fit) }),
                ]
            );
        }
        function stagePill(stage: Stage): HTMLElement {
            return h("span.dr-stage" + tone(stage), null, [h("i"), t("stages." + stage)]);
        }
        function mailBadge(kind: Mail): HTMLElement {
            return h("span.dr-mail.is-" + kind, {
                text: t("mail." + kind),
                title: t("mail.help." + kind),
            });
        }
        function whyLine(c: Company): string {
            return c.ruledOut
                ? t("companies.ruledOutWhy", { reason: co(c, "ruledOut") })
                : co(c, "why");
        }

        /* ── Moves ── */
        /** Switch area or screen. Prospects reopens on the screen it was left on. */
        function show(area: Area, screen?: Screen): void {
            tl.cancel();
            st.busy = null;
            st.open = null;
            st.menu = false;
            st.area = area;
            st.screen = screen ?? (area === "brand" ? "compose" : st.last);
            if (area === "prospects") st.last = st.screen;
            paint();
        }
        /** Take the entrance classes off once they have played, so the finished screen never depends on an animation clock still running. */
        function settle(): void {
            root.querySelectorAll<HTMLElement>(".d-fade").forEach(el => {
                el.classList.remove("d-fade");
                el.style.animationDelay = "";
            });
        }
        function play(ms: number, busy: NonNullable<typeof st.busy>, done: () => void): void {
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
            tl.at(ms, () => {
                st.busy = null;
                done();
                paint();
                st.fresh = null;
                tl.at(800, settle);
            });
        }
        function findCompanies(): void {
            st.area = "prospects";
            st.screen = st.last = "companies";
            st.open = null;
            st.picked = [];
            play(800, "run", () => {
                st.fresh = "companies";
            });
        }
        /** Move the picked leads to Qualified, as the bulk bar does; the rest are named as not moved. */
        function qualifyPicked(): void {
            const picked = COMPANIES.filter(c => st.picked.includes(c.id));
            const moving = picked.filter(c => stageOf(c) === "lead");
            const refused = picked.filter(c => stageOf(c) !== "lead");
            moving.forEach(c => {
                st.stage[c.id] = "qualified";
            });
            if (moving[0]) st.moved = moving[0].id;
            st.picked = [];
            paint();
            if (moving.length) toast(t("bulk.moved", { count: moving.length }));
            if (refused.length)
                toast(
                    t("bulk.notMoved", {
                        names: new Intl.ListFormat(opts.locale, { type: "conjunction" }).format(
                            refused.slice(0, 3).map(c => c.name)
                        ),
                    })
                );
        }
        function moveTo(c: Company, to: Stage): void {
            st.stage[c.id] = to;
            st.menu = false;
            if (BOARD.includes(to)) st.moved = c.id;
            refocus = "stage";
            paint();
        }
        function openCompany(id: string): void {
            tl.cancel();
            st.busy = null;
            st.area = "prospects";
            st.open = id;
            st.menu = false;
            refocus = "crumb";
            paint();
        }
        function closeCompany(): void {
            refocus = "open-" + (st.open ?? "");
            st.open = null;
            st.menu = false;
            paint();
        }
        function draft(): void {
            st.area = "brand";
            st.screen = "compose";
            play(700, "draft", () => {
                st.fresh = "post";
            });
        }
        /** Check the claims one at a time. */
        function check(): void {
            st.area = "brand";
            st.screen = "compose";
            st.panel = "claims";
            tl.cancel();
            if (still) {
                st.checked = CLAIMS.length;
                paint();
                return;
            }
            st.checked = 0;
            st.busy = "check";
            paint();
            CLAIMS.forEach((_, i) => {
                tl.at(420 * (i + 1), () => {
                    st.checked = i + 1;
                    if (i === CLAIMS.length - 1) st.busy = null;
                    paint();
                });
            });
        }
        /** Publish, schedule or save, whichever is chosen; `said` is the note once it is done. */
        function schedule(said?: string): void {
            st.area = "brand";
            st.screen = "compose";
            st.panel = "publish";
            st.done = false;
            play(650, "publish", () => {
                st.done = true;
                st.fresh = "slot";
                if (said) toast(said);
            });
        }

        /* ── Prospects ── */
        function head(
            title: string,
            sub: Node | string | null,
            actions?: HTMLElement | null
        ): HTMLElement {
            return h("div.dr-head", null, [
                h("h3.dr-title", { text: title }),
                sub ? h("span.d-muted.d-small", { "aria-live": "polite" }, [sub]) : null,
                actions ? h("span.dr-grow") : null,
                actions ?? null,
            ]);
        }
        function skeleton(lines: number[]): HTMLElement[] {
            return lines.map(w => h("div.d-skel", { style: "width:" + String(w) + "%" }));
        }

        function segment(pane: HTMLElement): void {
            function field(
                key: "who" | "where" | "what" | "describe",
                label: string,
                placeholder: string,
                hint: string,
                area?: boolean
            ): HTMLElement {
                const input = h((area ? "textarea" : "input") + ".d-input", {
                    type: area ? null : "text",
                    rows: area ? "2" : null,
                    "data-k": "seg-" + key,
                    placeholder,
                    "aria-label": label,
                }) as HTMLInputElement | HTMLTextAreaElement;
                input.value = st[key];
                input.addEventListener("input", () => {
                    st[key] = input.value;
                });
                input.addEventListener("keydown", (e: Event) => {
                    if (e instanceof KeyboardEvent && e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        findCompanies();
                    }
                });
                return h("label.dr-fld", null, [
                    h("span", { text: label }),
                    input,
                    h("small", { text: hint }),
                ]);
            }
            const companies = st.intent === "companies";
            pane.appendChild(
                h("section.dr-panel.dr-setup", { "data-part": "segment" }, [
                    h("div", null, [
                        h("h3.dr-title", { text: t("seg.title") }),
                        h("p.d-muted.d-small", { style: "margin-top:3px", text: t("seg.body") }),
                    ]),
                    h(
                        "div.d-seg",
                        { role: "group", "aria-label": t("seg.intent") },
                        (["partners", "companies"] as const).map(k =>
                            h("button", {
                                type: "button",
                                "data-k": "intent-" + k,
                                "aria-pressed": st.intent === k ? "true" : "false",
                                text: t("seg." + k),
                                onclick: () => {
                                    st.intent = k;
                                    refocus = "intent-" + k;
                                    paint();
                                },
                            })
                        )
                    ),
                    companies
                        ? field(
                              "describe",
                              t("seg.describe"),
                              t("seg.describePlaceholder"),
                              t("seg.describeHint"),
                              true
                          )
                        : null,
                    companies
                        ? null
                        : field(
                              "who",
                              t("seg.buyers"),
                              t("seg.buyersPlaceholder"),
                              t("seg.buyersHint")
                          ),
                    field(
                        "where",
                        t("seg.where"),
                        t("seg.wherePlaceholder"),
                        companies ? t("seg.whereHintCompanies") : t("seg.whereFromProfile")
                    ),
                    companies
                        ? null
                        : field(
                              "what",
                              t("seg.offering"),
                              t("seg.offeringPlaceholder"),
                              t("seg.offeringFromProfile")
                          ),
                    h("div.dr-submit", null, [
                        h("button.d-btn.d-btn--primary", {
                            type: "button",
                            "data-k": "find",
                            html: icon("search", t("seg.submit")),
                            onclick: findCompanies,
                        }),
                    ]),
                ])
            );
        }

        function card(c: Company, i: number): HTMLElement {
            const stage = stageOf(c);
            const picked = st.picked.includes(c.id);
            const fresh = st.fresh === "companies";
            return h(
                "article.dr-card" + (picked ? ".is-picked" : "") + (fresh ? ".d-fade" : ""),
                { style: fresh ? "animation-delay:" + String(Math.min(i, 6) * 60) + "ms" : null },
                [
                    h("div.dr-pic.dr-t" + String(c.pic), null, [
                        h("input.d-check", {
                            type: "checkbox",
                            "data-k": "pick-" + c.id,
                            checked: picked,
                            "aria-label": t("companies.select", { name: c.name }),
                            onchange: () => {
                                st.picked = picked
                                    ? st.picked.filter(id => id !== c.id)
                                    : st.picked.concat([c.id]);
                                refocus = "pick-" + c.id;
                                paint();
                            },
                        }),
                        h("span", { "aria-hidden": "true", text: initials(c.name) }),
                        c.isNew ? h("span.dr-new", { text: t("companies.newBadge") }) : null,
                    ]),
                    h("div.dr-cbody", null, [
                        h("button.dr-name", {
                            type: "button",
                            "data-k": "open-" + c.id,
                            text: c.name,
                            title: t("companies.open", { name: c.name }),
                            onclick: () => openCompany(c.id),
                        }),
                        h("span.dr-meta.d-trunc", null, [
                            t("co.hq"),
                            h("span.dr-dom", { text: " · " + c.host }),
                        ]),
                        h("p.dr-why", { title: whyLine(c), text: whyLine(c) }),
                        h("div.dr-cfoot", null, [
                            fit(c),
                            stagePill(stage),
                            h("span.dr-ppl", { title: t("companies.people") }, [
                                h("span", { html: LSIcon("users", 12) }),
                                c.unprofiled ? "0" : "1",
                            ]),
                        ]),
                    ]),
                ]
            );
        }

        function companies(pane: HTMLElement): void {
            const running = st.busy === "run";
            const fresh = COMPANIES.filter(c => c.isNew).length;
            const shown = st.view === "new" ? COMPANIES.filter(c => c.isNew) : COMPANIES;
            pane.appendChild(
                head(
                    t("companies.title"),
                    running
                        ? t("companies.running")
                        : t("companies.subNew", { count: COMPANIES.length, fresh })
                )
            );
            pane.appendChild(
                h("div.dr-line", null, [
                    h(
                        "div.d-seg",
                        { role: "group", "aria-label": t("companies.view") },
                        (["all", "new"] as const).map(v =>
                            h(
                                "button",
                                {
                                    type: "button",
                                    "data-k": "view-" + v,
                                    "aria-pressed": st.view === v ? "true" : "false",
                                    onclick: () => {
                                        st.view = v;
                                        st.picked = [];
                                        refocus = "view-" + v;
                                        paint();
                                    },
                                },
                                [
                                    t("companies.views." + v),
                                    h("i.dr-vcount", {
                                        text: String(v === "new" ? fresh : COMPANIES.length),
                                    }),
                                ]
                            )
                        )
                    ),
                    h("div.dr-acts", null, [
                        h("button.d-btn", {
                            type: "button",
                            "data-k": "simulate",
                            title: t("companies.simulateHint"),
                            html: icon("sparkles", t("companies.simulate")),
                            onclick: () =>
                                opts.go ? opts.go("scenarios") : toast(t("companies.simulateNote")),
                        }),
                        h("button.d-btn.d-btn--primary", {
                            type: "button",
                            "data-k": "find",
                            disabled: running,
                            html: icon("search", t("seg.submit")),
                            onclick: findCompanies,
                        }),
                    ]),
                ])
            );
            const grid = h("div.dr-panel.dr-grid", {
                "data-part": "companies",
                "aria-live": "polite",
                "aria-busy": running ? "true" : "false",
                tabindex: "0",
                role: "group",
                "aria-label": t("companies.title"),
            });
            if (running)
                [0, 1, 2, 3, 4, 5].forEach(i => {
                    grid.appendChild(
                        h("div.dr-card.dr-skel", null, [
                            h("div.dr-pic"),
                            ...skeleton([62 - (i % 3) * 8, 88, 70 - i * 3]),
                        ])
                    );
                });
            else shown.forEach((c, i) => grid.appendChild(card(c, i)));
            if (st.picked.length && !running) {
                grid.appendChild(
                    h(
                        "div.dr-bulk",
                        {
                            role: "toolbar",
                            "aria-label": t("bulk.selected", { count: st.picked.length }),
                        },
                        [
                            h("b", { text: t("bulk.selected", { count: st.picked.length }) }),
                            h("button.d-btn.d-btn--primary", {
                                type: "button",
                                "data-k": "outreach",
                                text: t("bulk.outreach"),
                                onclick: () =>
                                    toast(t("bulk.outreachNote", { count: st.picked.length })),
                            }),
                            h("button.d-btn", {
                                type: "button",
                                "data-k": "qualify",
                                text: t("bulk.qualify"),
                                onclick: qualifyPicked,
                            }),
                            h("button.d-btn", {
                                type: "button",
                                "data-k": "exclude",
                                text: t("bulk.exclude"),
                                onclick: () =>
                                    toast(t("bulk.excludeNote", { count: st.picked.length })),
                            }),
                            h("button.d-btn.d-btn--ghost", {
                                type: "button",
                                "data-k": "clear",
                                text: t("bulk.clear"),
                                onclick: () => {
                                    st.picked = [];
                                    paint();
                                },
                            }),
                        ]
                    )
                );
            }
            pane.appendChild(grid);
        }

        /** Why the app refuses a move, in its own words; null when it is allowed (apps/web/src/server/prospects/adapter.ts). */
        function refusal(c: Company, to: Stage): string | null {
            const from = stageOf(c);
            if (!ALLOWED[from].includes(to)) {
                const rank = FUNNEL.indexOf(from);
                if (rank >= 0 && FUNNEL.includes(to) && FUNNEL.indexOf(to) < rank)
                    return t("moves.backOne");
                const next = ALLOWED[from].find(
                    s => FUNNEL.indexOf(s) > rank && !EXITS.includes(s)
                );
                return next
                    ? t("moves.moveFirst", { stage: next })
                    : t("moves.notFrom", { stage: from });
            }
            const rank = FUNNEL.indexOf(to);
            if (rank >= FUNNEL.indexOf("contacted") && !c.owner) return t("moves.owner");
            if (rank >= FUNNEL.indexOf("meeting") && rank < FUNNEL.indexOf("won") && !c.next)
                return t("moves.nextStep");
            return null;
        }
        function stageMenu(c: Company): HTMLElement {
            const current = stageOf(c);
            function item(to: Stage): HTMLElement {
                const why = to === current ? null : refusal(c, to);
                return h(
                    "button.dr-mi",
                    {
                        type: "button",
                        role: "menuitem",
                        disabled: to === current || !!why,
                        onclick: () => moveTo(c, to),
                    },
                    [
                        stagePill(to),
                        to === current
                            ? h("small", { text: t("moves.current") })
                            : why
                              ? h("small", { text: why })
                              : null,
                    ]
                );
            }
            return h("div.dr-menu", { role: "menu", "aria-label": t("moves.moveTo") }, [
                h("span.d-label", { text: t("moves.moveTo") }),
                ...FUNNEL.slice(1).map(item),
                h("div.dr-msep", { role: "separator" }),
                ...EXITS.map(item),
            ]);
        }
        function companyPage(pane: HTMLElement, c: Company): void {
            const stage = stageOf(c);
            pane.appendChild(
                h("div.dr-crumb", null, [
                    h("button", {
                        type: "button",
                        "data-k": "crumb",
                        text: t("companies.title"),
                        onclick: closeCompany,
                    }),
                    h("span", { "aria-hidden": "true", text: "/" }),
                    h("span.d-trunc.dr-strong", { text: c.name }),
                ])
            );
            const stageBtn = h("button.dr-stagebtn", {
                type: "button",
                "data-k": "stage",
                "aria-haspopup": "menu",
                "aria-expanded": st.menu ? "true" : "false",
                "aria-label": t("moves.aria", { stage: t("stages." + stage) }),
                onclick: () => {
                    st.menu = !st.menu;
                    refocus = "stage";
                    paint();
                },
            });
            stageBtn.appendChild(stagePill(stage));
            stageBtn.insertAdjacentHTML("beforeend", LSIcon("chevron-down", 12));
            pane.appendChild(
                h("div.dr-cohead", null, [
                    h("div.d-col", null, [
                        h("h3.dr-title", { text: c.name }),
                        h("div.dr-cometa", null, [
                            h("span.dr-mono", { text: c.host }),
                            h("span", { text: t("co.hq") }),
                            h("span", { text: t("company.staff", { size: c.size }) }),
                            fit(c, true),
                        ]),
                    ]),
                    h("div.dr-acts", null, [
                        stageBtn,
                        h("button.d-btn.d-btn--primary", {
                            type: "button",
                            "data-k": "add-people",
                            disabled: !!c.unprofiled,
                            title: c.unprofiled ? t("company.noPeopleYet") : null,
                            text: t("company.addPeople"),
                            onclick: () => toast(t("company.addPeopleNote", { company: c.name })),
                        }),
                        st.menu ? stageMenu(c) : null,
                    ]),
                ])
            );
            const why = c.ruledOut
                ? h("p.d-small.dr-whyp", { text: whyLine(c) })
                : h(
                      "ul.dr-claims",
                      null,
                      Array.from({ length: c.fits }, (_, i) =>
                          h("li", null, [
                              co(c, "fit" + String(i + 1)),
                              h("span.dr-cite", { text: String(Math.min(i, c.ev.length - 1) + 1) }),
                          ])
                      )
                  );
            const evidence = h(
                "div.dr-panel",
                null,
                c.ev.map((path, i) =>
                    h("div.dr-ev", null, [
                        h("b", { text: String(i + 1) }),
                        h("div.d-trunc", null, [
                            co(c, "ev" + String(i + 1) + "t") + " ",
                            h("span.dr-mono", { text: c.host + path }),
                        ]),
                        h("p", {
                            text: t("company.quote", { quote: co(c, "ev" + String(i + 1) + "q") }),
                        }),
                    ])
                )
            );
            const sourcesLink = h("button.dr-link", {
                type: "button",
                "data-k": "to-sources",
                text: t("company.sources"),
                onclick: () => (opts.go ? opts.go("knowledge") : toast(t("company.sourcesNote"))),
            });
            const saved = t("company.profileSaved", { sources: "\uE000", title: c.name })
                .split(/(\uE000)/)
                .map(part => (part === "\uE000" ? sourcesLink : part));
            const person = c.unprofiled
                ? h("p.d-small.dr-whyp", { text: t("company.noPeople") })
                : h("div.dr-person", null, [
                      h("span.d-avatar", { text: c.who ? initials(c.who) : "@" }),
                      h("span.d-col", null, [
                          h("span.d-trunc.dr-strong", {
                              text: c.who ?? t("company.inbox", { local: c.inbox ?? "" }),
                          }),
                          h("span.d-muted.d-small.d-trunc", {
                              text: c.who ? co(c, "role") : t("company.sharedInbox"),
                          }),
                      ]),
                      mailBadge(c.mail),
                  ]);
            const profile = c.unprofiled
                ? h("div.dr-empty", null, [
                      h("b", { text: t("company.notProfiled") }),
                      h("p", { text: t("company.notProfiledBody") }),
                  ])
                : null;
            pane.appendChild(
                h("div.dr-cols", null, [
                    profile ??
                        h("div.d-col", { style: "gap:12px" }, [
                            h("div", null, [
                                h("h4.dr-h", {
                                    style: "margin-bottom:5px",
                                    text: t("company.whyFit"),
                                }),
                                why,
                            ]),
                            h("div", null, [
                                h(
                                    "div.d-row",
                                    { style: "justify-content:space-between;margin-bottom:5px" },
                                    [
                                        h("h4.dr-h", { text: t("company.evidence") }),
                                        h("span.d-muted.d-small", {
                                            text: t("company.evidenceAside", {
                                                count: c.ev.length,
                                            }),
                                        }),
                                    ]
                                ),
                                evidence,
                            ]),
                        ]),
                    h("div.dr-side", null, [
                        h("div.dr-box", null, [
                            h("h4.dr-h", { text: t("company.people") }),
                            person,
                            h("p.d-muted.dr-fine", { text: t("company.outreachRule") }),
                        ]),
                        h("div.dr-box", null, [
                            h("h4.dr-h", { text: t("company.foundVia") }),
                            h("span.dr-chip", { text: "OpenStreetMap" }),
                            c.unprofiled ? null : h("p.d-muted.dr-fine", null, saved),
                        ]),
                        c.ruledOut
                            ? h("div.dr-box", null, [
                                  h("h4.dr-h", { text: t("company.fitTitle", { fit: c.fit }) }),
                                  h("div.dr-fitrow", null, [
                                      h("span.d-muted", { text: t("company.notAFit") }),
                                      h("span.dr-warn", { text: co(c, "ruledOut") }),
                                  ]),
                              ])
                            : null,
                    ]),
                ])
            );
        }

        function deals(pane: HTMLElement): void {
            const waiting = leads();
            pane.appendChild(
                head(
                    t("deals.title"),
                    h("span", null, [
                        t("deals.inMotion", { count: COMPANIES.length - waiting }) + " · ",
                        h("button.dr-leads", {
                            type: "button",
                            "data-k": "to-leads",
                            text: t("deals.leads", { count: waiting }),
                            onclick: () => show("prospects", "companies"),
                        }),
                    ])
                )
            );
            pane.appendChild(
                h(
                    "div.dr-board",
                    {
                        "data-part": "deals",
                        "aria-live": "polite",
                        tabindex: "0",
                        role: "group",
                        "aria-label": t("deals.board"),
                    },
                    BOARD.map(stage => {
                        const items = inStage(stage);
                        // A deal that has just moved goes to the top of its new column.
                        items.sort((a, b) => Number(b.id === st.moved) - Number(a.id === st.moved));
                        return h("section.dr-colm", { "aria-label": t("stages." + stage) }, [
                            h("header", null, [
                                t("stages." + stage),
                                h("span", { text: String(items.length) }),
                            ]),
                            h(
                                "div.dr-cards",
                                null,
                                items.length
                                    ? items.map(c => {
                                          const moved = c.id === st.moved;
                                          // A lead qualified in this sitting has no next step yet.
                                          const line = c.next
                                              ? co(c, "next")
                                              : c.stale
                                                ? t("deals.noActivity", { count: c.stale })
                                                : t("deals.lastActivity", {
                                                      when: t("deals.justNow"),
                                                  });
                                          const owner = c.owner
                                              ? (OWNERS[c.owner] ?? t("deals.you"))
                                              : null;
                                          return h(
                                              "article.dr-deal" +
                                                  (c.stale ? ".is-stale" : "") +
                                                  (moved ? ".is-moved" : "") +
                                                  (moved && st.fresh === "deal" ? ".d-fade" : ""),
                                              null,
                                              [
                                                  h("button.dr-name", {
                                                      type: "button",
                                                      "data-k": "open-" + c.id,
                                                      text: c.name,
                                                      title: t("companies.open", { name: c.name }),
                                                      onclick: () => openCompany(c.id),
                                                  }),
                                                  h(
                                                      "div.dr-next.d-trunc" +
                                                          (c.stale ? ".is-stale" : ""),
                                                      { text: line, title: line }
                                                  ),
                                                  h("div.dr-dfoot", null, [
                                                      fit(c),
                                                      c.owner
                                                          ? h("span.d-avatar", {
                                                                text: c.owner,
                                                                title: owner ?? "",
                                                            })
                                                          : null,
                                                  ]),
                                              ]
                                          );
                                      })
                                    : [h("p.dr-none", { text: t("deals.empty") })]
                            ),
                        ]);
                    })
                )
            );
        }

        /* ── Brand ── */
        function compose(pane: HTMLElement): void {
            const net = NETWORKS[st.net];
            const text = postText();
            const [a, b, c] = postParts();
            const drafting = st.busy === "draft";
            const status = st.done
                ? st.when === "now"
                    ? "published"
                    : st.when === "later"
                      ? "scheduled"
                      : "draft"
                : "draft";
            const post = drafting
                ? h(
                      "div.dr-post.dr-post--busy",
                      { "aria-busy": "true" },
                      skeleton([34, 94, 88, 72, 91, 40])
                  )
                : h(
                      "div.dr-post" + (st.fresh === "post" ? ".d-fade" : ""),
                      { "aria-live": "polite" },
                      [
                          h("div.d-row", null, [
                              h("span.d-avatar", { text: "A" }),
                              h("div.d-grow", null, [
                                  h("div.d-h", { text: "Acme" }),
                                  h("div.d-muted.d-small", {
                                      text: t("compose.channel", {
                                          network: net.name,
                                          kind: t("compose.kinds." + net.kind),
                                      }),
                                  }),
                              ]),
                              h("span.d-badge", { text: t("status." + status) }),
                          ]),
                          h("p", null, [
                              a,
                              st.edited
                                  ? null
                                  : h(
                                        "span" +
                                            (st.anyway || st.checked < CLAIMS.length
                                                ? ""
                                                : ".dr-flag"),
                                        { text: b }
                                    ),
                              c,
                          ]),
                      ]
                  );
            const accent = h("em", { text: t("compose.accent") });
            pane.appendChild(
                h(
                    "div.dr-head",
                    null,
                    h(
                        "h3.dr-title",
                        null,
                        t("compose.heading", { accent: "\uE000" })
                            .split(/(\uE000)/)
                            .map(part => (part === "\uE000" ? accent : part))
                    )
                )
            );
            const prompt = h("textarea.d-input.dr-prompt", {
                rows: "2",
                "data-k": "prompt",
                placeholder: t("compose.placeholder"),
                "aria-label": t("compose.placeholder"),
            }) as HTMLTextAreaElement;
            prompt.value = st.prompt;
            prompt.addEventListener("input", () => {
                st.prompt = prompt.value;
            });
            prompt.addEventListener("keydown", e => {
                if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    redraft();
                }
            });
            pane.appendChild(
                h("div.dr-brand", null, [
                    h("section.dr-panel.dr-composer", { "data-part": "compose" }, [
                        h("div.dr-line", null, [
                            h(
                                "div.d-seg",
                                { role: "group", "aria-label": t("compose.platform") },
                                (Object.keys(NETWORKS) as Net[]).map(k =>
                                    h("button", {
                                        type: "button",
                                        "data-k": "net-" + k,
                                        "aria-pressed": st.net === k ? "true" : "false",
                                        text: NETWORKS[k].name,
                                        onclick: () => {
                                            st.net = k;
                                            st.done = false;
                                            paint();
                                        },
                                    })
                                )
                            ),
                            h("span.dr-count", {
                                text:
                                    new Intl.NumberFormat(opts.locale).format(text.length) +
                                    " / " +
                                    new Intl.NumberFormat(opts.locale).format(net.limit),
                                title: t("compose.characters", { count: text.length }),
                            }),
                        ]),
                        prompt,
                        h("div.dr-line", null, [
                            h(
                                "div.d-seg",
                                { role: "group", "aria-label": t("compose.tone") },
                                TONES.map(k =>
                                    h("button", {
                                        type: "button",
                                        "data-k": "tone-" + k,
                                        "aria-pressed": st.tone === k ? "true" : "false",
                                        text: t("tones." + k),
                                        onclick: () => {
                                            tl.cancel();
                                            st.busy = null;
                                            st.tone = k;
                                            st.done = false;
                                            // The new draft fades in, unless the visitor asked for less motion.
                                            st.fresh = still ? null : "post";
                                            paint();
                                            st.fresh = null;
                                            if (!still) tl.at(600, settle);
                                        },
                                    })
                                )
                            ),
                            h("button.d-btn", {
                                type: "button",
                                "data-k": "draft",
                                style: "margin-left:auto",
                                disabled: drafting,
                                html: icon("sparkles", t("compose.generate")),
                                onclick: redraft,
                            }),
                        ]),
                        post,
                    ]),
                    h("div.dr-side", null, [claimsPanel(), publishPanel()]),
                ])
            );
        }
        function redraft(): void {
            if (st.prompt.trim()) toast(t("compose.generateNote"));
            st.done = false;
            draft();
        }
        function fold(
            name: "claims" | "publish",
            title: string,
            summary: HTMLElement | null,
            body: () => (HTMLElement | null)[],
            lead?: HTMLElement
        ): HTMLElement {
            const open = st.panel === name;
            return h("section.dr-panel.dr-acc", { "data-part": name, "aria-live": "polite" }, [
                h(
                    "button.dr-acc__head",
                    {
                        type: "button",
                        "data-k": "fold-" + name,
                        "aria-expanded": open ? "true" : "false",
                        onclick: () => {
                            st.panel = name;
                            paint();
                        },
                    },
                    [
                        lead ?? null,
                        h("span.dr-acc__txt", null, [h("span.dr-h", { text: title }), summary]),
                        h("span", { html: LSIcon(open ? "chevron-up" : "chevron-down", 13) }),
                    ]
                ),
                open ? h("div.dr-acc__body", null, body()) : null,
            ]);
        }
        function claimsPanel(): HTMLElement {
            const list = CLAIMS.map((c, i) => ({ ...c, i })).filter(c => c.doc ?? !st.edited);
            const backed = list.filter(c => c.doc).length;
            const checking = st.busy === "check";
            const bad = list.length - backed;
            const title = checking
                ? t("claims.checking")
                : t("claims.title", { supported: backed, total: list.length });
            const summary = checking
                ? h("span.dr-acc__sum", {
                      text:
                          String(Math.min(st.checked + 1, list.length)) +
                          " / " +
                          String(list.length),
                  })
                : null;
            const lead = h("span.dr-acc__lead" + (checking ? "" : bad ? ".is-bad" : ".is-ok"), {
                html: LSIcon(
                    checking ? "circle-dashed" : bad ? "circle-alert" : "circle-check",
                    14
                ),
            });
            return fold(
                "claims",
                title,
                summary,
                () => {
                    const rows: (HTMLElement | null)[] = list.map((c, n) => {
                        const claim = t("claims.c" + String(c.i));
                        if (n >= st.checked)
                            return h("div.dr-claim", null, [
                                h("span", { html: LSIcon("circle-dashed", 13) }),
                                h("span.d-muted", { text: claim }),
                            ]);
                        return h("div.dr-claim" + (c.doc ? "" : ".is-bad"), null, [
                            h("span", {
                                html: LSIcon(c.doc ? "circle-check" : "circle-alert", 13),
                            }),
                            h("span", { text: claim }),
                            h("small", {
                                text: c.doc
                                    ? t("claims.supported", { doc: c.doc })
                                    : t("claims.unsupported"),
                            }),
                        ]);
                    });
                    if (!checking && bad && !st.anyway)
                        rows.push(
                            h("div.dr-gate", null, [
                                h("span", { text: t("claims.gateTitle", { count: bad }) }),
                                h("div.d-row", null, [
                                    h("button.d-btn", {
                                        type: "button",
                                        "data-k": "back-edit",
                                        text: t("claims.gateCancel"),
                                        onclick: () => {
                                            st.edited = true;
                                            st.done = false;
                                            paint();
                                        },
                                    }),
                                    h("button.d-btn", {
                                        type: "button",
                                        "data-k": "anyway",
                                        text: t("claims.gateConfirm"),
                                        onclick: () => {
                                            st.anyway = true;
                                            paint();
                                        },
                                    }),
                                ]),
                            ])
                        );
                    return rows;
                },
                lead
            );
        }
        function publishPanel(): HTMLElement {
            const net = NETWORKS[st.net];
            const date = st.at.slice(0, 10);
            const [hh, mm] = st.at.slice(11, 16).split(":").map(Number);
            const day = dayNo(st.when === "now" ? TODAY : date);
            const monday = day - ((day + 3) % 7); // 1 Jan 1970 was a Thursday
            const stop = blocked();
            const working = st.busy === "publish";
            const at = new Date(day * 864e5 + ((hh ?? 9) * 60 + (mm ?? 0)) * 6e4);
            const time = new Intl.DateTimeFormat(dateLocale, {
                hour: "numeric",
                minute: "2-digit",
                timeZone: "UTC",
            }).format(at);
            const when = new Intl.DateTimeFormat(dateLocale, {
                weekday: "short",
                day: "numeric",
                month: "short",
                hour: "numeric",
                minute: "2-digit",
                timeZone: "UTC",
            }).format(at);
            const label =
                st.when === "now"
                    ? t("publish.publishTo", { count: 1 })
                    : st.when === "later"
                      ? t("publish.schedule")
                      : t("publish.saveDraft");
            const doneLabel =
                st.when === "now"
                    ? t("publish.published", { count: 1 })
                    : st.when === "later"
                      ? t("publish.scheduled", { count: 1 })
                      : t("publish.saved", { count: 1 });
            const summary = h("span.dr-acc__sum", {
                text:
                    st.when === "later" ? t("publish.laterAt", { when }) : t("publish." + st.when),
            });
            const weekday = new Intl.DateTimeFormat(dateLocale, {
                weekday: "short",
                timeZone: "UTC",
            });
            return fold("publish", t("publish.title"), summary, () => {
                const picker =
                    st.when === "later"
                        ? (h("input.d-input.dr-when", {
                              type: "datetime-local",
                              "data-k": "at",
                              "aria-label": t("publish.title"),
                              value: st.at,
                          }) as HTMLInputElement)
                        : null;
                picker?.addEventListener("change", () => {
                    if (!picker.value) return;
                    st.at = picker.value;
                    st.done = false;
                    paint();
                });
                return [
                    h(
                        "div.dr-radios",
                        { role: "radiogroup", "aria-label": t("publish.whenAria") },
                        WHENS.map(w =>
                            h("label", null, [
                                h("input", {
                                    type: "radio",
                                    name: radios,
                                    "data-k": "when-" + w,
                                    checked: st.when === w,
                                    onchange: () => {
                                        st.when = w;
                                        st.done = false;
                                        refocus = "when-" + w;
                                        paint();
                                    },
                                }),
                                t("publish." + w),
                            ])
                        )
                    ),
                    picker,
                    h(
                        "div.dr-week",
                        { role: "group", "aria-label": t("publish.week") },
                        Array.from({ length: 7 }, (_, i) => {
                            const d = new Date((monday + i) * 864e5);
                            const on = st.when !== "draft" && monday + i === day;
                            return h(
                                "div.dr-day" + (monday + i === dayNo(TODAY) ? ".is-today" : ""),
                                null,
                                [
                                    h("span", null, [
                                        weekday.format(d) + " ",
                                        h("b", { text: String(d.getUTCDate()) }),
                                    ]),
                                    on
                                        ? h(
                                              "span.dr-slot" +
                                                  (st.done ? "" : ".is-planned") +
                                                  (st.fresh === "slot" ? ".d-fade" : ""),
                                              {
                                                  text:
                                                      st.when === "now"
                                                          ? t("publish.slotNow")
                                                          : time,
                                                  title: net.name,
                                              }
                                          )
                                        : null,
                                ]
                            );
                        })
                    ),
                    h("div.d-row", { style: "flex-wrap:wrap" }, [
                        st.done
                            ? h("button.d-btn", {
                                  type: "button",
                                  "data-k": "go",
                                  disabled: true,
                                  html: icon("check", doneLabel),
                              })
                            : h("button.d-btn.d-btn--primary", {
                                  type: "button",
                                  "data-k": "go",
                                  disabled: stop || working,
                                  text: working ? t("publish.saving") : label,
                                  onclick: () =>
                                      schedule(
                                          t("publish." + st.when + "Note", { network: net.name })
                                      ),
                              }),
                        h("button.d-btn", {
                            type: "button",
                            "data-k": "test",
                            html: icon("flask-conical", t("publish.test")),
                            onclick: () =>
                                opts.go ? opts.go("scenarios") : toast(t("publish.testNote")),
                        }),
                    ]),
                    stop ? h("span.dr-block", { text: t("claims.gateTitle", { count: 1 }) }) : null,
                ];
            });
        }

        function paint(): void {
            const active = document.activeElement;
            const key =
                refocus ?? (active && root.contains(active) ? active.getAttribute("data-k") : null);
            refocus = null;
            const company = st.area === "prospects" ? find(st.open) : undefined;
            main.textContent = "";
            main.appendChild(
                h("div.dr-top", null, [
                    h(
                        "div.d-seg",
                        { role: "group", "aria-label": t("app.areas") },
                        (["prospects", "brand"] as const).map(a =>
                            h("button", {
                                type: "button",
                                "data-k": "area-" + a,
                                "aria-pressed": st.area === a ? "true" : "false",
                                text: t("app." + a),
                                onclick: () => show(a),
                            })
                        )
                    ),
                    h(
                        "div.dr-tabs",
                        {
                            role: "group",
                            "aria-label":
                                st.area === "brand"
                                    ? t("app.brandScreens")
                                    : t("app.prospectsScreens"),
                        },
                        SCREENS[st.area].map(s => {
                            const count =
                                s === "companies"
                                    ? COMPANIES.length
                                    : s === "deals"
                                      ? COMPANIES.length - leads()
                                      : null;
                            return h(
                                "button.dr-tab",
                                {
                                    type: "button",
                                    "data-k": "tab-" + s,
                                    "aria-current": st.screen === s && !company ? "page" : null,
                                    onclick: () => show(st.area, s),
                                },
                                [
                                    t("nav." + s),
                                    count == null ? null : h("i", { text: String(count) }),
                                ]
                            );
                        })
                    ),
                ])
            );
            const pane = h("div.dr-pane");
            if (company) companyPage(pane, company);
            else if (st.screen === "home") segment(pane);
            else if (st.screen === "companies") companies(pane);
            else if (st.screen === "deals") deals(pane);
            else compose(pane);
            main.appendChild(h("div.dr-screen", null, [pane]));
            D.focus(root, PARTS[st.step]);
            if (key)
                root.querySelector<HTMLElement>('[data-k="' + key + '"]')?.focus({
                    preventScroll: true,
                });
        }

        /* A click elsewhere closes the stage menu; Escape closes the menu, then the company. */
        function onClick(e: MouseEvent): void {
            if (
                !st.menu ||
                (e.target instanceof Element && e.target.closest(".dr-menu,.dr-stagebtn"))
            )
                return;
            st.menu = false;
            paint();
        }
        function onKey(e: KeyboardEvent): void {
            if (e.key !== "Escape") return;
            if (st.menu) {
                st.menu = false;
                refocus = "stage";
                paint();
            } else if (st.open) closeCompany();
        }
        root.addEventListener("click", onClick);
        root.addEventListener("keydown", onKey);

        function setStep(i: number, o?: StepOptions): void {
            const now = still || !!o?.instant;
            tl.cancel();
            reset();
            st.step = i;
            st.area = i < 3 ? "prospects" : "brand";
            st.screen =
                (["home", "companies", "deals", "compose", "compose", "compose"] as const)[i] ??
                "compose";
            if (i < 3) st.last = st.screen;
            // After a run, the list opens on what the run found.
            if (i === 1) st.view = "new";
            if (i === 2) {
                // One lead has just been qualified.
                st.stage.copper = "qualified";
                st.moved = "copper";
            }
            if (i === 5) {
                st.edited = true;
                st.panel = "publish";
                st.done = true;
            }
            if (now) {
                paint();
                return;
            }
            if (i === 1) findCompanies();
            else if (i === 2) {
                st.stage = {};
                st.moved = null;
                paint();
                tl.at(750, () => {
                    st.stage.copper = "qualified";
                    st.moved = "copper";
                    st.fresh = "deal";
                    paint();
                    st.fresh = null;
                    tl.at(600, settle);
                });
            } else if (i === 3) draft();
            else if (i === 4) check();
            else if (i === 5) schedule();
            else paint();
        }

        reset();
        st.step = 1;
        st.view = "new";
        paint();
        return {
            setStep,
            destroy() {
                tl.cancel();
                root.removeEventListener("click", onClick);
                root.removeEventListener("keydown", onKey);
            },
        };
    },
};

export default sample;
