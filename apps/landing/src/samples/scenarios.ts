/*
 * Scenarios sample: say what happens, fill the seats, pick a size, watch the
 * room, read why people moved.
 * Steps match the Scenarios journey: 0 situation · 1 seats · 2 size · 3 room · 4 report.
 *
 * Words come from src/messages/<locale>/samples/scenarios.json through opts.t.
 * The names of people, companies and files stay here; roles, what people say
 * and the report are in the catalogue.
 *
 * The people, and where each stands after every round, come from a small
 * seeded generator (no Math.random), so every visitor sees the same room, and
 * nobody moves more than one step a round, as in the app.
 *
 * Sources as on main (apps/web/src/app/employer/tools/scenarios/_screens/NewScreen.tsx):
 * Prospects is a source in every workspace, from every segment or one; comments
 * on your posts come from Brand, a beta app, so that switch carries a Beta tag.
 */
import { LSIcon } from "./icons";
import { D, R, type Kid, type Sample, type StepOptions } from "./runtime";

const h = R.h;

D.css(
    "scenarios",
    [
        /* the form */
        ".ds-side{width:264px;display:flex;flex-direction:column;gap:2px;padding:8px;min-height:0;overflow:auto}",
        ".ds-block{display:flex;flex-direction:column;gap:4px;padding:5px 6px}",
        ".ds-text{display:block;resize:none;line-height:1.4}",
        ".ds-starters{display:flex;flex-direction:column;gap:2px}",
        ".ds-starter{display:block;width:100%;padding:2px 9px;border:1px solid var(--line);border-radius:var(--r-md);background:var(--panel);color:var(--ink-2);font-size:11.5px;line-height:1.3}",
        ".ds-starter:hover{border-color:var(--ink-4);color:var(--ink)}",
        ".ds-starter[aria-pressed=true]{border-color:transparent;background:var(--accent-soft);color:var(--accent-ink)}",
        ".ds-toggle{display:flex;align-items:center;gap:8px;padding:1.5px 0;cursor:pointer;min-width:0;font-size:12.5px}",
        ".ds-toggle .ls-beta{margin-left:auto;flex-shrink:0}",
        ".ds-sw{appearance:none;-webkit-appearance:none;margin:0;padding:0;border:0;width:26px;height:15px;border-radius:var(--r-full);background:var(--line);position:relative;flex-shrink:0;cursor:pointer;transition:background .15s var(--ease)}",
        ".ds-sw::before{content:'';position:absolute;top:2px;left:2px;width:11px;height:11px;border-radius:50%;background:var(--ink-2);transition:transform .15s var(--ease),background .15s var(--ease)}",
        ".ds-sw:checked{background:var(--accent)}",
        ".ds-sw:checked::before{transform:translateX(11px);background:var(--accent-fg)}",
        ".ds-pick{display:flex;flex-direction:column;gap:2px;padding:0 0 3px;min-width:0}",
        /* The site's base hides [hidden] without !important, so a class that sets display would show it. */
        ".ds-pick[hidden]{display:none}",
        ".ds-pick .d-input{padding:2px 4px;font-size:11px}",
        ".ds-tl{min-width:0;line-height:1.3}",
        ".ds-jrow{flex-wrap:wrap;row-gap:2px}",
        ".ds-jrow .d-label{flex:1 0 auto}",
        ".ds-seg{display:flex}",
        ".ds-seg button{flex:1;display:flex;flex-direction:column;align-items:center;padding:2px;line-height:1.3;white-space:nowrap}",
        ".ds-seg small{font-family:var(--font-mono);font-size:10px;color:var(--ink-3)}",
        ".ds-est{display:flex;align-items:baseline;justify-content:space-between;gap:8px}",
        ".ds-est b{font-weight:600;font-variant-numeric:tabular-nums}",
        ".ds-status{display:flex;align-items:center;gap:6px;min-height:17px;font-size:11.5px;color:var(--ink-3)}",
        ".ds-status.ds-live{color:var(--accent-ink)}",
        /* the stage */
        ".ds-stage{flex:1;min-width:0;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:8px;padding:10px 12px 12px;--ds-0:var(--danger);--ds-1:color-mix(in oklch,var(--danger) 55%,var(--panel));--ds-2:var(--ink-4);--ds-3:color-mix(in oklch,var(--info) 55%,var(--panel));--ds-4:var(--info)}",
        ".ds-top{display:flex;flex-wrap:wrap;gap:10px}",
        ".ds-room{flex:.8 1 262px;min-width:0;display:flex;flex-direction:column;gap:5px;padding:7px 10px 8px;border:1px solid var(--line);background:var(--panel)}",
        ".d-root .ds-room,.d-root .ds-results{border-radius:var(--r-md)}",
        ".ds-roomhead{display:flex;align-items:baseline;flex-wrap:wrap;gap:0 8px}",
        ".ds-hemi{position:relative;width:100%;max-width:272px;margin:0 auto}",
        ".ds-hemi svg{width:100%;height:auto;overflow:visible}",
        ".ds-band{fill:var(--bg-2);stroke:var(--line-2)}",
        ".ds-p{transition:transform .34s var(--ease)}",
        ".ds-c{fill:var(--panel);stroke:var(--line);stroke-width:1.25;transition:fill .25s var(--ease)}",
        ".ds-f0 .ds-c{fill:var(--ds-0);stroke:none}",
        ".ds-f1 .ds-c{fill:var(--ds-1);stroke:none}",
        ".ds-f2 .ds-c{fill:var(--ds-2);stroke:none}",
        ".ds-f3 .ds-c{fill:var(--ds-3);stroke:none}",
        ".ds-f4 .ds-c{fill:var(--ds-4);stroke:none}",
        ".ds-ring{fill:none;stroke:transparent;stroke-width:2}",
        ".ds-p.ds-sel .ds-ring{stroke:var(--ink)}",
        ".ds-seats{position:absolute;inset:0}",
        ".ds-seat{position:absolute;aspect-ratio:1;border-radius:50%;transform:translate(-50%,-50%);transition:left .34s var(--ease),top .34s var(--ease)}",
        ".ds-seat:hover{box-shadow:0 0 0 2px var(--ink-3)}",
        ".ds-seat:focus-visible{outline-offset:1px;border-radius:50%}",
        ".ds-bowl{position:absolute;left:50%;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;line-height:1.15;pointer-events:none;white-space:nowrap;font-size:11.5px;color:var(--ink-2)}",
        ".ds-bowl b{font-size:20px;font-weight:600;letter-spacing:var(--ls-tight);color:var(--ink);font-variant-numeric:tabular-nums}",
        ".ds-bowl small{font-size:11.5px;font-weight:500;letter-spacing:0;color:var(--ink-3);margin-left:3px}",
        ".ds-legend{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:var(--ink-3)}",
        ".ds-key,.ds-end{display:inline-flex;align-items:center;gap:2px}",
        ".ds-end{gap:5px;white-space:nowrap}",
        ".ds-sq{width:9px;height:9px;border-radius:2px;flex-shrink:0}",
        ".ds-b0{background:var(--ds-0)}.ds-b1{background:var(--ds-1)}.ds-b2{background:var(--ds-2)}.ds-b3{background:var(--ds-3)}.ds-b4{background:var(--ds-4)}",
        ".ds-scrub{display:flex;align-items:center;gap:8px;padding-top:6px;border-top:1px solid var(--line-2)}.ds-scrub .d-btn{padding:3px 9px}",
        ".ds-range{flex:1;min-width:40px;height:16px;margin:0;padding:0;accent-color:var(--accent)}",
        ".ds-rv{min-width:42px;text-align:right;font-variant-numeric:tabular-nums}",
        ".ds-info{flex:1.3 1 214px;min-width:0;display:flex;flex-direction:column;gap:8px}",
        ".ds-sum{display:flex;flex-direction:column;gap:2px;min-height:57px}",
        ".ds-sides{display:flex;flex-wrap:wrap;gap:1px 10px;font-size:12px;color:var(--ink-2)}",
        ".ds-sides span{display:inline-flex;align-items:center;gap:5px}",
        ".ds-sides b{font-weight:600;color:var(--ink);font-variant-numeric:tabular-nums}",
        ".ds-cardbox{flex:1;min-height:180px}",
        ".ds-card{flex:1;display:flex;flex-direction:column;gap:6px;padding:9px 10px}",
        ".ds-who{display:flex;flex-direction:column;min-width:0;flex:1;line-height:1.3}",
        ".ds-x{display:inline-flex;padding:3px;border-radius:var(--r-xs);color:var(--ink-3)}",
        ".ds-x:hover{background:var(--panel-2);color:var(--ink)}",
        ".ds-from{display:flex;flex-wrap:wrap;align-items:center;gap:2px 6px;min-width:0}",
        ".ds-dots{display:flex;flex-wrap:wrap;align-items:center;gap:3px;padding:3px 2px}",
        ".ds-dot{width:8px;height:8px;border-radius:50%;flex-shrink:0}",
        ".ds-dot.ds-now{box-shadow:0 0 0 1.5px var(--panel),0 0 0 3px var(--ink-2)}",
        ".ds-hint{flex:1;display:flex;flex-direction:column;justify-content:center;gap:4px;padding:12px;border:1px dashed var(--line);border-radius:var(--r-md);color:var(--ink-3)}",
        ".ds-caveat{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--ink-3)}",
        ".ds-results{flex:1;display:flex;flex-direction:column;border:1px solid var(--line);background:var(--panel)}",
        ".ds-tabs{display:flex;align-items:center;gap:2px;padding:0 6px;border-bottom:1px solid var(--line-2)}",
        ".ds-tab{padding:6px 8px 5px;margin-bottom:-1px;border-bottom:2px solid transparent;font-size:12px;color:var(--ink-3);white-space:nowrap}",
        ".ds-tab:hover{color:var(--ink)}",
        ".ds-tab[aria-selected=true]{color:var(--ink);font-weight:500;border-bottom-color:var(--accent)}",
        ".ds-share{margin-left:auto;padding:3px 8px}",
        ".ds-panel{flex:1 1 148px;height:148px;overflow:auto;padding:9px 12px 10px;font-size:12px;line-height:1.45;color:var(--ink-2)}",
        ".ds-cols{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr) minmax(0,1.2fr);gap:6px 16px}",
        ".ds-col{display:flex;flex-direction:column;gap:4px;min-width:0}",
        ".ds-tp{display:block}",
        ".ds-tp b{margin-right:.35em}",
        ".ds-tp b,.ds-mover b{font-weight:600;color:var(--ink)}",
        ".ds-mover{display:flex;flex-direction:column;width:100%;padding:1px 4px;margin:0 -4px;border-radius:var(--r-xs);line-height:1.35}",
        ".ds-mover:hover,.ds-prow:hover{background:var(--panel-2)}",
        ".ds-q{display:flex;flex-direction:column;gap:1px}",
        ".ds-post{display:flex;gap:8px;padding:5px 0;min-width:0}",
        ".ds-post + .ds-post{border-top:1px solid var(--line-2)}",
        ".ds-postbody{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}",
        ".ds-plist{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1px 14px;margin-top:5px}",
        ".ds-prow{display:flex;align-items:center;gap:7px;width:100%;padding:3px 4px;border-radius:var(--r-xs);min-width:0}",
        ".ds-pname{color:var(--ink);white-space:nowrap}",
        ".ds-ask{display:flex;gap:6px}",
        ".ds-aq{color:var(--ink);font-weight:500}",
        ".ds-src{display:flex;align-items:center;gap:8px;padding:3px 0;min-width:0}",
        ".ds-src b{color:var(--ink);font-weight:400}",
        /* medium: still side by side, tighter. narrow: stacked. */
        "@container demo (max-width:860px){.ds-share span{display:none}.ds-panel{flex:1 1 auto;height:auto;overflow:visible}.ds-cols{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}",
        "@container demo (min-width:561px) and (max-width:860px){.ds-side{width:216px}.ds-seg button{font-size:11.5px}.ds-room{flex-basis:224px}.ds-info{flex-basis:176px}.ds-hemi{max-width:228px}.ds-legend{font-size:10px}.ds-key,.ds-scrub label{display:none}.ds-info:has(.ds-card) .ds-sum{display:none}.ds-cardbox{min-height:120px}.ds-card .d-label{white-space:nowrap}.ds-card .d-chip svg{display:none}.ds-panel{min-height:216px}.ds-col:nth-child(3){grid-column:1/-1;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:4px 16px}.ds-col:nth-child(3)>.d-label{grid-column:1/-1}}",
        "@container demo (max-width:560px){.ds-side{width:auto}.ds-cardbox{min-height:270px}.ds-cols,.ds-plist{grid-template-columns:minmax(0,1fr)}.ds-tab{padding-left:6px;padding-right:6px}.ds-panel{min-height:324px}}",
    ].join("")
);

/* ── Sample data: names stay here, words are catalogue keys ── */
type Source = "files" | "prospects" | "comments" | "profile";
type Kind = Source | "";
type SizeId = "quick" | "standard" | "deep";
type Cls = "crit" | "soft" | "mid" | "pro";
interface Size {
    k: SizeId;
    n: number;
    r: number;
    turn: number;
}

/* The app's starters (scenarios.new.starters), in the app's order; a situation of your own uses "custom". */
const STARTERS = ["raisePrices", "freeCompetitor", "chatOnly", "oldestPlan"];
/* What the room says per situation: how many lines each kind of person has (packs.<id>.<cls>.<n>). */
const PACK_LINES: Record<string, Record<Cls, number>> = {
    raisePrices: { crit: 4, soft: 4, mid: 2, pro: 3 },
    freeCompetitor: { crit: 3, soft: 3, mid: 1, pro: 2 },
    chatOnly: { crit: 3, soft: 3, mid: 1, pro: 2 },
    oldestPlan: { crit: 3, soft: 3, mid: 1, pro: 2 },
    custom: { crit: 3, soft: 3, mid: 1, pro: 2 },
};
/* The seat sources, in the app's order. `used` is how the Sources tab names it. */
const SWITCHES: { k: Source; used: string; beta?: boolean }[] = [
    { k: "profile", used: "profile" },
    { k: "files", used: "search" },
    { k: "prospects", used: "prospects" },
    { k: "comments", used: "comments", beta: true },
];
const USED_ORDER: Source[] = ["files", "prospects", "comments", "profile"];
const SOURCE_ICON: Record<Source, string> = {
    files: "file-text",
    prospects: "building-2",
    comments: "message-square",
    profile: "briefcase",
};
/* Prospects' segments (names in form.segments), with how many companies each holds. */
const SEGMENTS: { k: string; n: number }[] = [
    { k: "logistics", n: 14 },
    { k: "services", n: 9 },
];
const SIZES: Size[] = [
    { k: "quick", n: 15, r: 4, turn: 2 },
    { k: "standard", n: 30, r: 8, turn: 4 },
    { k: "deep", n: 80, r: 15, turn: 4 },
];
const STANDARD = SIZES[1]!;
const STANCE = ["stronglyCritical", "critical", "neutral", "supportive", "stronglySupportive"];
const WALLET = ["yes", "maybe", "no"];
const TABS = ["report", "feed", "people", "ask", "sources"];
const PARTS = ["situation", "seats", "size", "room", "report"];

const FIRST =
    "Maya Tomás Ines Jonah Aiko Bram Selma Dev Carys Omar Lena Mateo Nia Viktor Hana Idris Freya Caleb Yara Anders Mei Rafael Zadie Emeka Signe Paolo Tessa Arjun Wren Kofi Elif Hugo".split(
        " "
    );
const LAST =
    "Lindqvist Brandt Marsh Devlin Okonkwo Sorensen Achterberg Vance Kowalczyk Nakagawa Pereira Hollis Drummond Ferreira Yilmaz Abara Quint Renner Salo Tindall Oyelaran Marchetti Lund Castillo Bergström Iyer Novak".split(
        " "
    );
/* Job titles of people at prospect companies (titles.<k>) and roles of everyone else (roles.<k>). */
const TITLES = ["ops", "finance", "it", "support", "buyer", "founder"];
const ROLES = [
    "opsLogistics",
    "financeClinics",
    "founderStudio",
    "officeRetailer",
    "itSchools",
    "headOfSupport",
    "accountAgency",
    "buyerContractor",
    "programmeNonprofit",
    "partnerAccounting",
    "practiceDental",
    "ownerRoaster",
    "teamLeadOldPlan",
    "bookkeeper",
];
const COMPANIES = [
    "Northwind Logistics",
    "Brightline Hosting",
    "Harbor Print Co",
    "Kestrel Analytics",
    "Mesa Courier",
    "Atlas Legal LLP",
];
/* Files people are built from, and what a record in each is (record.unit). */
const FILES: [string, string][] = [
    ["Customer discovery", "interview"],
    ["Support tickets Q3", "page"],
    ["Churn survey 2026", "response"],
    ["Renewal call notes", "page"],
];
/* Where people come from, in every twenty seats; "" is a seat no record fills. */
const KINDS: Kind[] = [
    ...repeat<Kind>("files", 8),
    ...repeat<Kind>("prospects", 4),
    ...repeat<Kind>("comments", 3),
    ...repeat<Kind>("profile", 2),
    ...repeat<Kind>("", 3),
];
function repeat<T>(value: T, n: number): T[] {
    return Array.from({ length: n }, () => value);
}

/* ── The room's geometry: a half-circle of rows, seats ordered left to right ── */
const W = 320;
const H = 180;
interface Seat {
    x: number;
    y: number;
    a: number;
    r: number;
}
interface Layout {
    seats: Seat[];
    size: number;
    cx: number;
    cy: number;
    outer: number;
    inner: number;
}
function seatLayout(count: number): Layout {
    const rows = count <= 7 ? 1 : count <= 24 ? 2 : count <= 48 ? 3 : 4;
    const share = rows === 1 ? 1 : rows === 2 ? 0.56 : rows === 3 ? 0.46 : 0.4;
    const room = W - 12;
    const floor = 0.07;
    const max = count <= 15 ? 26 : 22;
    function shape(size: number): {
        outer: number;
        inner: number;
        radii: number[];
        per: number[];
        spacing: number;
    } {
        const outer = (room - size) / 2;
        const inner = rows === 1 ? outer : outer * share;
        const radii: number[] = [];
        for (let i = 0; i < rows; i++)
            radii.push(rows === 1 ? outer : inner + ((outer - inner) * i) / (rows - 1));
        const total = radii.reduce((a, r) => a + r, 0);
        const per = radii.map(r => Math.floor((count * r) / total));
        let left = count - per.reduce((a, n) => a + n, 0);
        for (let i = rows - 1; left > 0; i = (i - 1 + rows) % rows) {
            per[i]!++;
            left--;
        }
        let spacing = rows > 1 ? (outer - inner) / (rows - 1) : Infinity;
        radii.forEach((r, j) => {
            const n = per[j]!;
            if (n > 1)
                spacing = Math.min(spacing, 2 * r * Math.sin((Math.PI - 2 * floor) / (n - 1) / 2));
        });
        return { outer, inner, radii, per, spacing };
    }
    let size = max;
    let s = shape(size);
    for (let n = 0; n < 8; n++) {
        const fit = Math.max(4, Math.min(max, s.spacing - 3));
        if (fit >= size - 0.25) break;
        size = fit;
        s = shape(size);
    }
    const cx = W / 2;
    const cy = H - 4 - size / 2;
    const seats: Seat[] = [];
    s.radii.forEach((radius, row) => {
        const n = s.per[row]!;
        for (let j = 0; j < n; j++) {
            const a =
                n === 1 ? Math.PI / 2 : Math.PI - floor - ((Math.PI - 2 * floor) * j) / (n - 1);
            seats.push({
                x: cx + radius * Math.cos(a),
                y: cy - radius * Math.sin(a),
                a,
                r: radius,
            });
        }
    });
    seats.sort((a, b) => b.a - a.a || a.r - b.r);
    return { seats, size, cx, cy, outer: s.outer, inner: s.inner };
}

/* ── The people: seeded, so every visitor sees the same room ── */
function rng(seed: number): () => number {
    return function () {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function shuffle<T>(list: T[], rand: () => number): T[] {
    for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        const t = list[i]!;
        list[i] = list[j]!;
        list[j] = t;
    }
    return list;
}
interface Person {
    id: number;
    first: string;
    name: string;
    kind: Kind;
    /** A prospect's job title (titles.<k>) and company. */
    title: string;
    company: string;
    /** Everyone else's role (roles.<k>); a prospect gets it when Prospects is off. */
    plain: string;
    /** The file a person from your files comes from, and the record in it. */
    file: number;
    record: number;
    /** What a person from the company profile was built from. */
    subject: "customers" | "pricing";
    /** Stance after each round, -2 strongly critical … 2 strongly supportive; [0] is the start. */
    h: number[];
    cls: Cls;
    voice: number;
    moves: number;
    firstUp: number;
    wallet: number;
    likes: number;
    replies: number;
}
interface World {
    N: number;
    R: number;
    T: number;
    mid: number;
    people: Person[];
    layout: Layout;
    orders: Person[][];
    counts: number[][];
    hardRound: number;
    hardN: number;
    upN: number;
    critAtTurn: number;
    critUp: number;
    critEnd: number;
    movers: Person[];
    featured: number;
    softened: Person[];
    quoted: Person[];
}
const WORLDS: Partial<Record<SizeId, World>> = {};
function build(size: Size): World {
    const N = size.n;
    const R = size.r;
    const T = size.turn;
    const rand = rng(4099 + N * 131 + R * 17);
    // Mostly critical at the start: 30% strongly critical, 37% critical, 20% neutral, 13% supportive.
    const quota = [0.3, 0.37, 0.2, 0.1, 0.03];
    const starts: number[] = [];
    let acc = 0;
    for (let k = 0; k < 5; k++) {
        acc += quota[k]! * N;
        while (starts.length < Math.round(acc)) starts.push(k - 2);
    }
    shuffle(starts, rand);
    const firsts = shuffle(FIRST.slice(), rand);
    const lasts = shuffle(LAST.slice(), rand);
    const kinds: Kind[] = [];
    for (let i = 0; i < N; i++) kinds.push(KINDS[i % KINDS.length]!);
    shuffle(kinds, rand);
    const seen: Record<Cls, number> = { soft: 0, crit: 0, mid: 0, pro: 0 };
    const people: Person[] = [];
    for (let i = 0; i < N; i++) {
        const s = starts[i]!;
        const d: number[] = [];
        for (let k = 0; k <= R; k++) d.push(0);
        // Before the turn a few harden, and a supporter or two cools.
        if (s > -2 && rand() < (s < 1 ? 0.2 : 0.3))
            d[1 + Math.floor(rand() * Math.max(1, T - 1))] = -1;
        const at = s + (d.indexOf(-1) > 0 ? -1 : 0);
        // After it the critics soften, one step a round at most.
        if (rand() < (at < 0 ? 0.8 : at === 0 ? 0.6 : at === 1 ? 0.3 : 0)) {
            const q = rand();
            let up = Math.min(R, T + 1 + (q < 0.55 ? 0 : q < 0.85 ? 1 : 2));
            d[up] = 1;
            const span = Math.max(3, Math.round((R - T) / 3));
            up += 1 + Math.floor(rand() * span);
            if (up <= R && at < 1 && rand() < 0.55) {
                d[up] = 1;
                up += 1 + Math.floor(rand() * span);
                if (up <= R && at < 0 && rand() < 0.4) d[up] = 1;
            }
        }
        const hist = [s];
        for (let k = 1; k <= R; k++) hist.push(Math.max(-2, Math.min(2, hist[k - 1]! + d[k]!)));
        const end = hist[R]!;
        const cls: Cls = end > s && s < 0 ? "soft" : end < 0 ? "crit" : end === 0 ? "mid" : "pro";
        const kind = kinds[i]!;
        const title = TITLES[Math.floor(rand() * TITLES.length)]!;
        const company = COMPANIES[Math.floor(rand() * COMPANIES.length)]!;
        const plain = ROLES[Math.floor(rand() * ROLES.length)]!;
        const file = Math.floor(rand() * rand() * FILES.length);
        let moves = 0;
        let firstUp = 0;
        for (let k = 1; k <= R; k++) {
            if (hist[k] !== hist[k - 1]) moves++;
            if (!firstUp && hist[k]! > hist[k - 1]!) firstUp = k;
        }
        const wr = rand();
        const first = firsts[i % firsts.length]!;
        // The same draws, in the same order, as the prototype this was ported from.
        const record = kind === "files" ? 1 + Math.floor(rand() * 9) : 0;
        const subject = kind === "profile" && rand() < 0.5 ? "customers" : "pricing";
        people.push({
            id: i,
            first,
            name: first + " " + lasts[(i * 5 + Math.floor(i / firsts.length)) % lasts.length]!,
            kind,
            title,
            company,
            plain,
            file,
            record,
            subject,
            h: hist,
            cls,
            voice: seen[cls]++,
            moves,
            firstUp,
            wallet:
                end > 0 ? 0 : end === -2 ? 2 : end === -1 ? (wr < 0.35 ? 2 : 1) : wr < 0.2 ? 0 : 1,
            likes: 6 + Math.floor(rand() * 14),
            replies: 2 + Math.floor(rand() * 6),
        });
    }
    const orders: Person[][] = [];
    const counts: number[][] = [];
    for (let r = 0; r <= R; r++) {
        orders.push(
            people
                .slice()
                .sort(
                    (a, b) =>
                        a.h[r]! - b.h[r]! || a.h[R]! - b.h[R]! || a.h[0]! - b.h[0]! || a.id - b.id
                )
        );
        const c = [0, 0, 0, 0, 0];
        people.forEach(p => c[p.h[r]! + 2]!++);
        counts.push(c);
    }
    // The round before the turn where most people hardened.
    let hardRound = 0;
    let hardN = 0;
    for (let r = 1; r <= T; r++) {
        const down = people.filter(p => p.h[r]! < p.h[r - 1]!).length;
        if (down > hardN) {
            hardN = down;
            hardRound = r;
        }
    }
    const crit = (r: number): number => counts[r]![0]! + counts[r]![1]!;
    const movers = people
        .filter(p => p.moves > 0)
        .sort(
            (a, b) =>
                b.moves - a.moves ||
                Math.abs(b.h[R]! - b.h[0]!) - Math.abs(a.h[R]! - a.h[0]!) ||
                (a.name < b.name ? -1 : 1)
        );
    // The seat the tour opens: someone from the files who came round.
    const fromFiles = movers.filter(p => p.kind === "files" && p.file === 0 && p.cls === "soft");
    const softened = people
        .filter(p => p.cls === "soft")
        .sort((a, b) => a.firstUp - b.firstUp || b.moves - a.moves || a.id - b.id);
    return {
        N,
        R,
        T,
        mid: Math.max(1, Math.round((R * 3) / 8)),
        people,
        layout: seatLayout(N),
        orders,
        counts,
        hardRound,
        hardN,
        upN: people.filter(p => p.h[T + 1]! > p.h[T]!).length,
        critAtTurn: crit(T),
        critUp: people.filter(p => p.h[T]! < 0 && p.h[T + 1]! > p.h[T]!).length,
        critEnd: crit(R),
        movers,
        featured: (fromFiles[0] ?? movers[0] ?? people[0]!).id,
        softened,
        // Quoted in the report: the first two people who came round, each with a different line.
        quoted: softened
            .filter(p => p.voice === 0 || p.voice === 1)
            .sort((a, b) => a.voice - b.voice),
    };
}

/** The product's own estimate (packages/simulation/src/estimate.ts): model calls and tokens for a run of this size. */
function credits(n: number, r: number): number {
    const turns = Math.ceil(n * (0.8 + (r - 1) * 0.45));
    const cast = Math.ceil(n / 10);
    return 11800 + cast * 2700 + n * 560 + turns * 1950;
}
function initials(name: string): string {
    const p = name.split(" ");
    return ((p[0] ?? "").charAt(0) + (p[p.length - 1] ?? "").charAt(0)).toUpperCase();
}

let seq = 0;

const sample: Sample = {
    steps: 5,
    mount: function (root, opts) {
        const t = opts.t;
        const uid = "ds" + ++seq;
        const starterText = (k: string): string => t("form.starters." + k);
        // phase: 0 not run · 1–5 the run's labels · 6 done
        const st: {
            text: string;
            on: Record<Source, boolean>;
            segment: string;
            size: SizeId;
            phase: number;
            round: number;
            sel: number | null;
            tab: number;
            step: number;
            playing: boolean;
        } = {
            text: starterText("raisePrices"),
            on: { files: true, prospects: true, comments: true, profile: true },
            segment: "all",
            size: "standard",
            phase: 6,
            round: 0,
            sel: null,
            tab: 0,
            step: 3,
            playing: false,
        };
        const tl = D.timeline();
        const frame = D.frame(root, {
            icon: "waypoints",
            title: t("app.title"),
            tabs: [t("app.tabRuns"), t("app.tabNew")],
            active: 0,
        });
        let seatG: SVGGElement[] = [];
        let seatB: HTMLElement[] = [];

        function size(): Size {
            return SIZES.find(s => s.k === st.size) ?? STANDARD;
        }
        function world(): World {
            const s = size();
            return WORLDS[s.k] ?? (WORLDS[s.k] = build(s));
        }
        /** Which situation's lines the room speaks: a starter's, or "custom" for your own. */
        function pack(): string {
            return STARTERS.find(k => starterText(k) === st.text.trim()) ?? "custom";
        }
        function says(p: Person): string {
            const id = pack();
            const n = PACK_LINES[id]?.[p.cls] ?? 1;
            return t("packs." + id + "." + p.cls + "." + String(p.voice % n));
        }
        function grounded(p: Person): boolean {
            return p.kind !== "" && st.on[p.kind];
        }
        function stance(s: number): string {
            return t("stance." + STANCE[s + 2]!);
        }
        function roleOf(p: Person): string {
            return grounded(p) && p.kind === "prospects"
                ? t("people.prospectRole", { title: t("titles." + p.title), company: p.company })
                : t("roles." + p.plain);
        }
        function recordOf(p: Person): string {
            const f = FILES[p.file]!;
            return p.kind === "files"
                ? t("record.file", { file: f[0], unit: f[1], n: p.record })
                : p.kind === "prospects"
                  ? t("record.prospect", { name: p.company })
                  : p.kind === "comments"
                    ? t("record.comment")
                    : t("record.profile", { subject: p.subject });
        }
        /** A list the way the app writes one (scenarios words.list). */
        function list(items: string[]): string {
            if (items.length < 2) return items.join("");
            return t("list.last", {
                rest: items.slice(0, -1).join(t("list.separator")),
                last: items[items.length - 1]!,
            });
        }
        /** A catalogue sentence with some of its values drawn as elements (a number in bold). */
        function rich(
            key: string,
            parts: Record<string, Node>,
            values?: Record<string, string | number>
        ): Kid[] {
            const names = Object.keys(parts);
            const all: Record<string, string | number> = { ...values };
            names.forEach((n, i) => {
                all[n] = "\u0001" + i + "\u0002";
            });
            return t(key, all)
                .split(/\u0001(\d+)\u0002/)
                .map((piece, j) =>
                    j % 2 === 0 ? piece : (parts[names[Number(piece)] ?? ""] ?? null)
                );
        }
        /** The round the room is showing, or null while the seats are still empty. */
        function shown(): number | null {
            return st.phase < 3
                ? null
                : st.phase === 3
                  ? 0
                  : st.phase === 4
                    ? world().mid
                    : st.round;
        }

        /* ── Left: the form ── */
        const ta = h("textarea.d-input.ds-text", {
            id: uid + "-sit",
            rows: "2",
            oninput: function () {
                st.text = ta.value;
                edited();
            },
        }) as HTMLTextAreaElement;
        const starterBtns = STARTERS.map(function (k) {
            return h("button.ds-starter", {
                type: "button",
                text: starterText(k),
                onclick: function () {
                    st.text = starterText(k);
                    ta.value = st.text;
                    edited();
                },
            });
        });
        const swEls = {} as Record<Source, HTMLInputElement>;
        const segment = h(
            "select.d-input",
            {
                id: uid + "-seg",
                onchange: function () {
                    st.segment = segment.value;
                    edited();
                },
            },
            [h("option", { value: "all", text: t("form.prospectsAll") })].concat(
                SEGMENTS.map(s =>
                    h("option", {
                        value: s.k,
                        text: t("form.prospectsSegment", {
                            name: t("form.segments." + s.k),
                            count: s.n,
                        }),
                    })
                )
            )
        ) as HTMLSelectElement;
        const pick = h("div.ds-pick", null, [
            h("label.d-muted.d-small", { for: uid + "-seg", text: t("form.prospectsFrom") }),
            segment,
        ]);
        const segBtns = SIZES.map(function (s) {
            return h(
                "button",
                {
                    type: "button",
                    "aria-label": t("form.presetAria", {
                        label: t("form.presets." + s.k),
                        people: s.n,
                        rounds: s.r,
                    }),
                    onclick: function () {
                        st.size = s.k;
                        buildRoom();
                        edited();
                    },
                },
                [
                    h("span", { text: t("form.presets." + s.k) }),
                    h("small", { text: s.n + " × " + s.r }),
                ]
            );
        });
        const estEl = h("b");
        const statusEl = h("div.ds-status", { "aria-live": "polite" });
        const side = h("div.d-side.ds-side", null, [
            h("div.ds-block", { "data-part": "situation" }, [
                h("label.d-label", { for: uid + "-sit", text: t("form.situation") }),
                ta,
                h("div.ds-starters", { role: "group", "aria-label": t("form.tryLabel") }, [
                    h("span.d-muted.d-small", { text: t("form.try") }),
                    ...starterBtns,
                ]),
            ]),
            h(
                "div.ds-block",
                { "data-part": "seats", role: "group", "aria-label": t("form.seats") },
                [
                    h("span.d-label", { text: t("form.seats") }),
                    ...SWITCHES.flatMap(function (s) {
                        const id = uid + "-" + s.k;
                        const sw = h("input.ds-sw", {
                            type: "checkbox",
                            role: "switch",
                            id,
                            checked: true,
                            onchange: function (e: Event) {
                                st.on[s.k] = (e.target as HTMLInputElement).checked;
                                edited();
                            },
                        }) as HTMLInputElement;
                        swEls[s.k] = sw;
                        const row = h("label.ds-toggle", { for: id }, [
                            sw,
                            h("span.ds-tl", { text: t("form.switches." + s.k) }),
                            s.beta
                                ? h("span.ls-beta", {
                                      text: t("form.beta"),
                                      title: t("form.betaNote"),
                                  })
                                : null,
                        ]);
                        return s.k === "prospects" ? [row, pick] : [row];
                    }),
                ]
            ),
            h("div.ds-block", { "data-part": "size" }, [
                h("div.d-row", null, [
                    h("span.d-label", { text: t("form.size") }),
                    h("span.d-muted.d-small", { text: t("form.sizeHint") }),
                ]),
                h(
                    "div.d-seg.ds-seg",
                    { role: "group", "aria-label": t("form.presetsLabel") },
                    segBtns
                ),
                h("div.ds-est", null, [h("span.d-muted", { text: t("form.estimate") }), estEl]),
                h("button.d-btn.d-btn--primary", {
                    type: "button",
                    html: LSIcon("play", 13) + "<span>" + R.esc(t("form.run")) + "</span>",
                    onclick: function () {
                        run(6);
                    },
                }),
                statusEl,
            ]),
        ]);

        /* ── Right: the room, the person, the tabs ── */
        const hemi = h("div.ds-hemi");
        const bowl = h("div.ds-bowl", { "aria-hidden": "true" });
        const range = h("input.ds-range", {
            type: "range",
            id: uid + "-round",
            "aria-label": t("room.scrubLabel"),
            min: "0",
            step: "1",
            oninput: function () {
                tl.cancel();
                st.playing = false;
                st.round = Number(range.value);
                paint();
            },
        }) as HTMLInputElement;
        const rangeOut = h("output.ds-rv.d-small.d-muted", { for: uid + "-round" });
        const replayBtn = h("button.d-btn", {
            type: "button",
            onclick: replay,
        }) as HTMLButtonElement;
        const sum = h("div.ds-sum", { "aria-live": "polite" });
        const cardBox = h("div.d-col.ds-cardbox");
        const panel = h("div.ds-panel", {
            role: "tabpanel",
            id: uid + "-panel",
            "aria-live": "polite",
        });
        const tabBtns = TABS.map(function (k, i) {
            return h("button.ds-tab", {
                type: "button",
                role: "tab",
                id: uid + "-tab" + i,
                "aria-controls": uid + "-panel",
                text: t("tabs." + k),
                onclick: function () {
                    st.tab = i;
                    paint();
                },
            });
        });
        const stage = h("div.ds-stage", null, [
            h("div.ds-top", null, [
                h(
                    "div.ds-room",
                    { "data-part": "room", role: "group", "aria-label": t("room.title") },
                    [
                        h("div.ds-roomhead", null, [
                            h("span.d-label", { text: t("room.label") }),
                            h("span.d-h", { text: t("room.title") }),
                        ]),
                        hemi,
                        h("div.ds-legend", { "aria-hidden": "true" }, [
                            h("span.ds-end", null, [h("span.ds-sq.ds-b0"), stance(-2)]),
                            h(
                                "span.ds-key",
                                null,
                                [1, 2, 3].map(i =>
                                    h("span.ds-sq.ds-b" + i, { title: stance(i - 2) })
                                )
                            ),
                            h("span.ds-end", null, [stance(2), h("span.ds-sq.ds-b4")]),
                        ]),
                        h("div.ds-scrub", null, [
                            replayBtn,
                            h("label.d-small.d-muted", {
                                for: uid + "-round",
                                text: t("room.round"),
                            }),
                            range,
                            rangeOut,
                        ]),
                    ]
                ),
                h("div.ds-info", null, [sum, cardBox]),
            ]),
            h("p.ds-caveat", {
                html: LSIcon("info", 13) + "<span>" + R.esc(t("caveat")) + "</span>",
            }),
            h("div.ds-results", { "data-part": "report" }, [
                h("div.ds-tabs", null, [
                    h(
                        "div.d-row",
                        {
                            role: "tablist",
                            "aria-label": t("tabs.label"),
                            style: "gap:2px",
                            onkeydown: function (e: Event) {
                                const key = (e as KeyboardEvent).key;
                                const by = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
                                if (!by) return;
                                e.preventDefault();
                                st.tab = (st.tab + by + TABS.length) % TABS.length;
                                paint();
                                tabBtns[st.tab]?.focus();
                            },
                        },
                        tabBtns
                    ),
                    h("button.d-btn.d-btn--ghost.ds-share", {
                        type: "button",
                        "aria-label": t("share"),
                        html: LSIcon("share-2", 12) + "<span>" + R.esc(t("share")) + "</span>",
                        onclick: function () {
                            opts.go?.("sharing");
                        },
                    }),
                ]),
                panel,
            ]),
        ]);
        frame.body.appendChild(side);
        frame.body.appendChild(stage);

        /** Draw the seats for the current size. Seats persist between rounds so they can glide. */
        function buildRoom(): void {
            const w = world();
            const L = w.layout;
            const r = L.size / 2;
            const ro = L.outer + r + 4;
            const ri = Math.max(8, L.inner - r - 4);
            const foot = r + 2;
            const path = [
                L.cx - ro,
                L.cy + foot,
                "L",
                L.cx - ro,
                L.cy,
                "A",
                ro,
                ro,
                0,
                0,
                1,
                L.cx + ro,
                L.cy,
                "L",
                L.cx + ro,
                L.cy + foot,
                "L",
                L.cx + ri,
                L.cy + foot,
                "L",
                L.cx + ri,
                L.cy,
                "A",
                ri,
                ri,
                0,
                0,
                0,
                L.cx - ri,
                L.cy,
                "L",
                L.cx - ri,
                L.cy + foot,
            ]
                .map(v => (typeof v === "number" ? String(Math.round(v * 10) / 10) : v))
                .join(" ");
            let svg =
                '<svg viewBox="0 0 ' +
                W +
                " " +
                H +
                '" aria-hidden="true" focusable="false"><path class="ds-band" d="M' +
                path +
                'Z"/>';
            w.people.forEach(function () {
                svg +=
                    '<g class="ds-p"><circle class="ds-ring" r="' +
                    (r + 1.8).toFixed(1) +
                    '"/><circle class="ds-c" r="' +
                    (r - 1).toFixed(1) +
                    '"/></g>';
            });
            svg += "</svg>";
            const layer = h(
                "div.ds-seats",
                {
                    role: "group",
                    onkeydown: function (e: Event) {
                        const key = (e as KeyboardEvent).key;
                        const by =
                            key === "ArrowRight" || key === "ArrowDown"
                                ? 1
                                : key === "ArrowLeft" || key === "ArrowUp"
                                  ? -1
                                  : 0;
                        const rd = shown();
                        if (rd == null || (!by && key !== "Home" && key !== "End")) return;
                        const order = w.orders[rd]!;
                        const at = order
                            .map(p => seatB[p.id])
                            .indexOf(document.activeElement as HTMLElement);
                        const next =
                            key === "Home"
                                ? 0
                                : key === "End"
                                  ? order.length - 1
                                  : (at + by + order.length) % order.length;
                        e.preventDefault();
                        seatB.forEach(b => (b.tabIndex = -1));
                        const b = seatB[order[next]!.id]!;
                        b.tabIndex = 0;
                        b.focus();
                    },
                },
                w.people.map(function (p) {
                    return h("button.ds-seat", {
                        type: "button",
                        style: "width:" + ((L.size + 3) / W) * 100 + "%",
                        onclick: function () {
                            st.sel = st.sel === p.id ? null : p.id;
                            paint();
                        },
                    });
                })
            );
            hemi.textContent = "";
            hemi.appendChild(h("div", { html: svg }));
            hemi.appendChild(layer);
            hemi.appendChild(bowl);
            bowl.style.bottom = ((H - L.cy) / H) * 100 + "%";
            seatG = Array.from(hemi.querySelectorAll<SVGGElement>(".ds-p"));
            seatB = Array.from(layer.children) as HTMLElement[];
            range.max = String(w.R);
        }

        function paintForm(): void {
            const w = world();
            starterBtns.forEach((b, i) =>
                b.setAttribute(
                    "aria-pressed",
                    st.text.trim() === starterText(STARTERS[i]!) ? "true" : "false"
                )
            );
            SWITCHES.forEach(s => (swEls[s.k].checked = st.on[s.k]));
            pick.hidden = !st.on.prospects;
            segment.value = st.segment;
            segBtns.forEach((b, i) =>
                b.setAttribute("aria-pressed", SIZES[i]!.k === st.size ? "true" : "false")
            );
            estEl.textContent = t("form.credits", { credits: credits(w.N, w.R) });
            const label =
                st.phase === 0
                    ? t("form.status.pending", { count: w.N })
                    : st.phase === 1
                      ? t("form.status.gathering")
                      : st.phase === 2
                        ? t("form.status.grounding")
                        : st.phase === 3
                          ? t("form.status.casting", { count: w.N })
                          : st.phase === 4
                            ? t("form.status.simulating", { round: w.mid, rounds: w.R })
                            : st.phase === 5
                              ? t("form.status.reporting")
                              : t("form.status.done");
            statusEl.className = "ds-status" + (st.phase > 0 && st.phase < 6 ? " ds-live" : "");
            statusEl.textContent = "";
            statusEl.appendChild(
                h("span.d-dot" + (st.phase === 6 ? ".d-dot--ok" : st.phase ? ".d-dot--accent" : ""))
            );
            statusEl.appendChild(h("span", { text: label }));
        }

        function paintRoom(): void {
            const w = world();
            const r = shown();
            const built = r != null;
            const shownRound = r ?? 0;
            const order = w.orders[shownRound]!;
            const c = w.counts[shownRound]!;
            const sides = { critical: c[0]! + c[1]!, neutral: c[2]!, supportive: c[3]! + c[4]! };
            const open = st.phase >= 5;
            const tabStop = open && st.sel != null ? st.sel : order[0]!.id;
            order.forEach(function (p, i) {
                const seat = w.layout.seats[i]!;
                const g = seatG[p.id]!;
                const b = seatB[p.id]!;
                g.style.transform =
                    "translate(" + seat.x.toFixed(1) + "px," + seat.y.toFixed(1) + "px)";
                g.setAttribute(
                    "class",
                    "ds-p" +
                        (built ? " ds-f" + (p.h[shownRound]! + 2) : "") +
                        (open && st.sel === p.id ? " ds-sel" : "")
                );
                b.style.left = (seat.x / W) * 100 + "%";
                b.style.top = (seat.y / H) * 100 + "%";
                b.hidden = !open;
                b.tabIndex = p.id === tabStop ? 0 : -1;
                if (built) {
                    const where = stance(p.h[shownRound]!);
                    b.title = t("room.seatTitle", { name: p.name, stance: where });
                    b.setAttribute(
                        "aria-label",
                        shownRound
                            ? t("room.seatAria", { name: p.name, stance: where, round: shownRound })
                            : t("room.seatAtStart", { name: p.name, stance: where })
                    );
                    b.setAttribute("aria-pressed", st.sel === p.id ? "true" : "false");
                }
            });
            seatB[0]?.parentElement?.setAttribute(
                "aria-label",
                built
                    ? t("room.summaryAria", { round: shownRound, ...sides })
                    : t("form.status.pending", { count: w.N })
            );
            bowl.textContent = "";
            if (built) {
                bowl.appendChild(
                    h("b", null, [
                        String(sides.supportive),
                        h("small", { text: t("room.ofTotal", { total: w.N }) }),
                    ])
                );
                bowl.appendChild(h("span", { text: t("room.supportive") }));
            } else {
                bowl.appendChild(h("b", { text: String(w.N) }));
                bowl.appendChild(h("span", { text: t("room.seatsWord", { count: w.N }) }));
            }
            range.disabled = !open;
            range.value = String(open ? st.round : 0);
            rangeOut.textContent = !open
                ? "–"
                : st.round
                  ? t("room.scrubOf", { round: st.round, rounds: w.R })
                  : t("room.start");
            replayBtn.disabled = !open;
            replayBtn.innerHTML =
                LSIcon(st.playing ? "pause" : "play", 12) +
                "<span>" +
                R.esc(t(st.playing ? "room.pause" : "room.replay")) +
                "</span>";
            replayBtn.setAttribute(
                "aria-label",
                t(st.playing ? "room.pauseAria" : "room.replayAria")
            );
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
            if (again) again.focus();
        }
        function choose(id: number | null): void {
            st.sel = id;
            paint();
        }

        function paintInfo(): void {
            const w = world();
            const r = shown();
            const id = pack();
            if (r == null) {
                const known = w.people.filter(grounded).length;
                redraw(sum, [
                    h("span.d-h", { text: t("info.size", { people: w.N, rounds: w.R }) }),
                    h("span.d-muted.d-small", { text: t("info.eachRound") }),
                ]);
                redraw(cardBox, [
                    h("div.ds-hint", null, [
                        h("span.d-label", { text: t("form.seats") }),
                        h("span", {
                            text: t("info.split", { grounded: known, invented: w.N - known }),
                        }),
                        h("span.d-small", { text: t("info.builtFrom") }),
                    ]),
                ]);
                return;
            }
            const c = w.counts[r]!;
            const moved = r ? w.orders[r]!.filter(p => p.h[r] !== p.h[r - 1]) : [];
            const names = moved.slice(0, 3).map(p => p.first);
            if (moved.length > 3) names.push(t("info.more", { count: moved.length - 3 }));
            const line = !r
                ? t("info.startNeutral", { neutral: c[2]!, total: w.N })
                : moved.length
                  ? t("info.moved", { names: list(names) })
                  : t("info.nobody");
            const count = (key: string, n: number, sq: number): HTMLElement =>
                h("span", null, [
                    h("span.ds-sq.ds-b" + sq),
                    ...rich("info.sides." + key, { count: h("b", { text: String(n) }) }),
                ]);
            redraw(sum, [
                h("div.d-row", null, [
                    h("span.d-h", {
                        text: r ? t("info.afterRound", { round: r }) : t("info.atStart"),
                    }),
                    r === w.T + 1
                        ? h("span.d-badge.d-badge--warn", {
                              title: t("packs." + id + ".event"),
                              html:
                                  LSIcon("zap", 10) +
                                  "<span>" +
                                  R.esc(t("info.eventAdded")) +
                                  "</span>",
                          })
                        : null,
                ]),
                h("div.ds-sides", null, [
                    count("critical", c[0]! + c[1]!, 0),
                    count("neutral", c[2]!, 2),
                    count("supportive", c[3]! + c[4]!, 4),
                ]),
                h("span.d-muted.d-small", { text: line }),
            ]);
            const p = st.phase >= 5 && st.sel != null ? w.people[st.sel] : undefined;
            if (!p) {
                redraw(cardBox, [
                    h("div.ds-hint", null, [
                        h("span", {
                            text:
                                st.phase >= 5
                                    ? t("card.pickSeat")
                                    : st.phase === 3
                                      ? t("card.building", { count: w.N })
                                      : t("info.eachRound"),
                        }),
                    ]),
                ]);
                return;
            }
            const real = grounded(p);
            const role = roleOf(p);
            const from = p.h[0]!;
            const now = p.h[r]!;
            redraw(cardBox, [
                h("div.d-card.ds-card", { role: "group", "aria-label": p.name }, [
                    h("div.d-row", null, [
                        h("span.d-avatar", { text: initials(p.name) }),
                        h("span.ds-who", null, [
                            h("b", { text: p.name }),
                            h("span.d-muted.d-small", { text: role }),
                        ]),
                        h("button.ds-x", {
                            type: "button",
                            "data-k": "close",
                            "aria-label": t("card.close", { name: p.name }),
                            html: LSIcon("x", 13),
                            onclick: function () {
                                choose(null);
                            },
                        }),
                    ]),
                    real
                        ? h("div.ds-from", null, [
                              h("span.d-badge.d-badge--ok", { text: t("card.grounded") }),
                              h("span.d-small.d-muted", { text: recordOf(p) }),
                          ])
                        : h("div.ds-from", null, [
                              h("span.d-badge.d-badge--warn", {
                                  html:
                                      LSIcon("sparkles", 10) +
                                      "<span>" +
                                      R.esc(t("card.invented")) +
                                      "</span>",
                              }),
                          ]),
                    h("div.d-col", null, [
                        h("div.d-row.ds-jrow", null, [
                            h("span.d-label.d-grow", { text: t("card.journey") }),
                            h("span.d-chip", {
                                html:
                                    LSIcon("wallet", 12) +
                                    "<span>" +
                                    R.esc(t("wallet." + WALLET[p.wallet]!)) +
                                    "</span>",
                            }),
                        ]),
                        h(
                            "div.ds-dots",
                            {
                                role: "img",
                                "aria-label": t("card.stanceByRound", {
                                    stances: p.h
                                        .map(s => stance(s).toLowerCase())
                                        .join(t("list.separator")),
                                }),
                            },
                            p.h.map((s, i) =>
                                h("span.ds-dot.ds-b" + (s + 2) + (i === r ? ".ds-now" : ""), {
                                    title: i
                                        ? t("card.dotRound", { round: i, stance: stance(s) })
                                        : t("card.dotStart", { stance: stance(s) }),
                                })
                            )
                        ),
                        h("span.d-small.d-muted", {
                            text:
                                from === now
                                    ? r
                                        ? t("card.throughout", { stance: stance(now) })
                                        : t("card.atStart", { stance: stance(now) })
                                    : t("card.move", { from: stance(from), to: stance(now) }),
                        }),
                    ]),
                    h("p.d-quote", { text: t("card.quote", { text: says(p) }) }),
                ]),
            ]);
        }

        function paintPanel(): void {
            const w = world();
            const id = pack();
            tabBtns.forEach((b, i) => {
                b.setAttribute("aria-selected", i === st.tab ? "true" : "false");
                b.tabIndex = i === st.tab ? 0 : -1;
            });
            panel.setAttribute("aria-labelledby", uid + "-tab" + st.tab);
            if (st.phase < (st.tab === 0 ? 6 : 5)) {
                redraw(panel, [
                    h("p.d-muted", {
                        text:
                            st.tab === 4 && st.phase
                                ? t("waiting.gathering")
                                : t("waiting." + TABS[st.tab]!),
                    }),
                ]);
                return;
            }
            function personBtn(p: Person, cls: string, kids: Kid[]): HTMLElement {
                return h(
                    "button." + cls,
                    {
                        type: "button",
                        "data-k": "p" + p.id,
                        title: t("report.open", { name: p.name }),
                        onclick: function () {
                            choose(p.id);
                        },
                    },
                    kids
                );
            }
            if (st.tab === 0) {
                redraw(panel, [
                    h("div.ds-cols", null, [
                        h("div.ds-col", null, [
                            h("span.d-label", { text: t("report.turningPoints") }),
                            w.hardN
                                ? h("p.ds-tp", null, [
                                      h("b", { text: t("report.round", { round: w.hardRound }) }),
                                      t("report.hardened", {
                                          text: t("packs." + id + ".hard"),
                                          count: w.hardN,
                                      }),
                                  ])
                                : null,
                            h("p.ds-tp", null, [
                                h("b", { text: t("report.round", { round: w.T + 1 }) }),
                                t("report.softened", {
                                    event: t("packs." + id + ".event"),
                                    count: w.upN,
                                }),
                            ]),
                        ]),
                        h("div.ds-col", null, [
                            h("span.d-label", { text: t("report.whoMoved") }),
                            ...w.movers.slice(0, 2).map(p =>
                                personBtn(p, "ds-mover", [
                                    h("b.d-trunc", { text: p.name }),
                                    h("span.d-small", {
                                        text: t("report.moverLine", {
                                            from: stance(p.h[0]!),
                                            to: stance(p.h[w.R]!).toLowerCase(),
                                            count: p.moves,
                                        }),
                                    }),
                                ])
                            ),
                        ]),
                        h("div.ds-col", null, [
                            h("span.d-label", { text: t("report.whatMoved") }),
                            ...w.quoted.map(p =>
                                h("div.ds-q", null, [
                                    h("span", { text: t("card.quote", { text: says(p) }) }),
                                    h("span.d-small.d-muted", {
                                        text: t("report.quoteBy", {
                                            who: p.name,
                                            round: p.firstUp,
                                        }),
                                    }),
                                ])
                            ),
                        ]),
                    ]),
                ]);
            } else if (st.tab === 1) {
                const critic = w.people.find(p => p.cls === "crit");
                const soft = w.softened[0];
                const post = (
                    who: Person | null,
                    tag: "situation" | "event",
                    when: string,
                    text: string,
                    meta?: string
                ): HTMLElement =>
                    h("div.ds-post", null, [
                        h(
                            "span.d-avatar",
                            who
                                ? { text: initials(who.name) }
                                : {
                                      html: LSIcon(
                                          tag === "situation" ? "message-square-text" : "zap",
                                          11
                                      ),
                                  }
                        ),
                        h("div.ds-postbody", null, [
                            h("div.d-row", null, [
                                who
                                    ? h("b.d-trunc", { text: who.name })
                                    : h("span.d-badge.d-badge--accent", {
                                          text: t("feed.tags." + tag),
                                      }),
                                h("span.d-small.d-muted", { text: when }),
                                h("span.d-grow"),
                                meta ? h("span.d-small.d-muted", { text: meta }) : null,
                            ]),
                            h("span", { text }),
                        ]),
                    ]);
                redraw(panel, [
                    post(
                        null,
                        "situation",
                        t("feed.opening"),
                        t("feed.whatHappensIf", {
                            text: st.text.trim() || starterText("raisePrices"),
                        })
                    ),
                    critic
                        ? post(
                              critic,
                              "situation",
                              t("feed.round", { round: 1 }),
                              says(critic),
                              t("feed.meta", { likes: critic.likes, comments: critic.replies })
                          )
                        : null,
                    post(
                        null,
                        "event",
                        t("feed.round", { round: w.T + 1 }),
                        t("packs." + id + ".event")
                    ),
                    soft
                        ? post(
                              soft,
                              "situation",
                              t("feed.round", { round: soft.firstUp }),
                              says(soft),
                              t("feed.meta", { likes: soft.likes, comments: soft.replies })
                          )
                        : null,
                ]);
            } else if (st.tab === 2) {
                const real = w.people.filter(grounded).length;
                redraw(panel, [
                    h("span", {
                        text: t("people.summary", {
                            count: w.N,
                            grounded: real,
                            invented: w.N - real,
                        }),
                    }),
                    h(
                        "div.ds-plist",
                        null,
                        w.movers.slice(0, 6).map(p =>
                            personBtn(p, "ds-prow", [
                                h("span.ds-dot.ds-b" + (p.h[w.R]! + 2)),
                                h("span.ds-pname", { text: p.name }),
                                h("span.d-small.d-muted.d-trunc.d-grow", { text: roleOf(p) }),
                                h(
                                    "span.d-badge" +
                                        (grounded(p) ? ".d-badge--ok" : ".d-badge--warn"),
                                    {
                                        text: grounded(p)
                                            ? t("people.grounded")
                                            : t("people.invented"),
                                    }
                                ),
                            ])
                        )
                    ),
                    h("span.d-small.d-muted", {
                        text: t("people.more", { count: w.N - Math.min(6, w.movers.length) }),
                    }),
                ]);
            } else if (st.tab === 3) {
                const input = h("input.d-input", {
                    type: "text",
                    "data-k": "ask",
                    "aria-label": t("ask.label"),
                    placeholder: t("ask.placeholder"),
                });
                redraw(panel, [
                    h("div.ds-ask", null, [
                        input,
                        h("button.d-btn", {
                            type: "button",
                            "data-k": "askbtn",
                            text: t("ask.ask"),
                            onclick: function () {
                                R.toast(t("ask.note"));
                            },
                        }),
                    ]),
                    h("div.d-col", { style: "gap:2px;margin-top:8px" }, [
                        h("div.d-row", null, [
                            h("span.d-badge.d-badge--accent", { text: t("ask.analyst") }),
                            h("b.d-trunc.ds-aq", { text: t("ask.question", { round: w.T }) }),
                        ]),
                        h("span", {
                            text: t("packs." + id + ".answer", {
                                turn: w.T,
                                next: w.T + 1,
                                up: w.critUp,
                                crit: w.critAtTurn,
                                left: w.critEnd,
                            }),
                        }),
                    ]),
                ]);
            } else {
                const used = USED_ORDER.filter(k => st.on[k]).map(k =>
                    t("sources.used." + (SWITCHES.find(s => s.k === k)?.used ?? k))
                );
                const groups: { name: string; kind: Source; n: number }[] = [];
                w.people.filter(grounded).forEach(function (p) {
                    if (p.kind === "") return;
                    const name =
                        p.kind === "files" ? FILES[p.file]![0] : t("sources.groups." + p.kind);
                    let g = groups.find(x => x.name === name);
                    if (!g) groups.push((g = { name, kind: p.kind, n: 0 }));
                    g.n++;
                });
                groups.sort((a, b) => b.n - a.n);
                redraw(panel, [
                    h("span", {
                        text: t("sources.builtFrom", {
                            used: used.length ? list(used) : t("sources.used.nothing"),
                        }),
                    }),
                    h(
                        "div.ds-plist",
                        null,
                        groups.slice(0, 6).map(g =>
                            h("div.ds-src", null, [
                                h("span.d-muted", { html: LSIcon(SOURCE_ICON[g.kind], 13) }),
                                h("b.d-trunc", { text: g.name }),
                                h("span.d-grow"),
                                h("span.d-small.d-muted", {
                                    text: t("sources.peopleBuilt", { count: g.n }),
                                    style: "white-space:nowrap",
                                }),
                            ])
                        )
                    ),
                ]);
            }
        }

        function paint(): void {
            paintForm();
            paintRoom();
            paintInfo();
            paintPanel();
            frame.setTab(st.phase === 6 ? 0 : 1);
            D.focus(root, PARTS[st.step]);
        }

        /** The visitor changed the form, so the room goes back to empty seats until it is run. */
        function edited(): void {
            tl.cancel();
            st.playing = false;
            st.phase = 0;
            st.sel = null;
            paint();
        }
        /** Play the run's labels once, up to `last` (5 stops at "Writing the report", 6 at "Done"). */
        function run(last: number): void {
            tl.cancel();
            st.playing = false;
            st.sel = null;
            st.round = world().R;
            st.phase = 1;
            paint();
            for (let p = 2; p <= last; p++)
                tl.at((p - 1) * 430, function () {
                    st.phase = p;
                    paint();
                });
        }
        /** Step through the rounds once, then stop on the last. */
        function replay(): void {
            tl.cancel();
            if (st.playing) {
                st.playing = false;
                paint();
                return;
            }
            const rounds = world().R;
            const gap = Math.min(280, Math.round(2000 / rounds));
            st.playing = true;
            st.round = 0;
            paint();
            for (let r = 1; r <= rounds; r++)
                tl.at(r * gap, function () {
                    st.round = r;
                    st.playing = r < rounds;
                    paint();
                });
        }

        function setStep(i: number, o?: StepOptions): void {
            tl.cancel();
            st.playing = false;
            st.step = i;
            st.round = world().R;
            st.sel = null;
            if (i === 0) {
                st.text = starterText("raisePrices");
                ta.value = st.text;
                st.phase = 0;
            } else if (i === 1) {
                st.phase = 0;
            } else if (i === 2) {
                st.phase = 5;
            } else {
                st.phase = 6;
                st.tab = 0;
                st.sel = world().featured;
            }
            if (i === 2 && !o?.instant) run(5);
            else paint();
            // If a host gives the window less height than it wants, bring the ringed part into view inside its own scroll box.
            D.fit(root);
        }

        ta.value = st.text;
        buildRoom();
        st.round = world().R;
        st.sel = world().featured;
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
