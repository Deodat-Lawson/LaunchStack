/*
 * Mindmap sample: describe a diagram and AI draws it, type steps and the
 * flowchart redraws as you type, expand a mind map topic with AI, give it a
 * look, add it to sources. Steps match the Mindmap journey:
 * 0 generate · 1 steps · 2 expand · 3 theme · 4 publish.
 *
 * Two kinds of diagram, as in the app: a flowchart written in the step
 * language (a subset of the app's: one step per line, a line ending in ? is a
 * decision, lines indented under it are its branches, `Label: step`, and
 * `-> Step` points at another step), and a mind map. Expand with AI works on
 * mind map topics only, as it does in the app, so steps 2 to 4 show the mind
 * map.
 *
 * Words come from src/messages/<locale>/samples/mindmap.json through opts.t,
 * including the example steps, which are the app's own example.
 */
import { LSIcon } from "./icons";
import { D, R, type Sample, type StepOptions } from "./runtime";

const h = R.h;
const esc = R.esc;

type FlowKind = "step" | "decision" | "term";
type Shape = FlowKind | "root" | "branch" | "leaf";
type Mode = "flow" | "map";

/** A box on the canvas, flowchart or mind map. */
interface Box {
    key: string;
    label: string;
    shape: Shape;
    lines: string[];
    w: number;
    h: number;
    x: number;
    y: number;
    cx: number;
    cy: number;
}
interface FlowNode extends Box {
    id: number;
    src: number;
    col: number;
    kind: FlowKind;
    /** End, or 结束: it goes nowhere. */
    end: boolean;
    /** The words on the arrow into it, when it is a branch. */
    branch: string | null;
    owner: FlowNode | null;
    branches: FlowNode[];
    /** Labelled arrows straight from a decision: `No: -> Check stock`. */
    exits: { label: string | null; want: string; to: FlowNode | null }[];
    /** A bare `Yes:` under a decision: the words on its arrow onward. */
    onward: string | null;
    want: string | null;
    to: FlowNode | null;
    /** A blank line came before it: nothing joins it to the line above. */
    apart: boolean;
    row: number;
}
interface Edge {
    a: Box;
    b: Box;
    pts: [number, number][];
    curve?: boolean;
    label: string;
    lx: number;
    ly: number;
    anchor: "start" | "middle";
}
interface Plan {
    boxes: Box[];
    edges: Edge[];
    W: number;
    H: number;
    dropped: number;
    mode: Mode;
}
interface Jump {
    a: FlowNode;
    b: FlowNode;
    side: "L" | "R" | "D";
    lane: number;
    label: string;
}
interface Topic {
    id: string;
    parent: string | null;
    depth: number;
}

D.css(
    "mindmap",
    [
        ".dm-main{flex:1;min-width:0;display:flex;flex-direction:column}",
        /* describe bar */
        ".dm-gen{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:4px 8px;margin:10px 12px 0;padding:7px 11px 9px;border:1px solid var(--line);background:var(--bg-2)}",
        ".dm-gl1{grid-column:1;grid-row:1}",
        ".dm-gl2{grid-column:2/4;grid-row:1}",
        ".dm-gen .d-input{grid-column:1;grid-row:2}",
        ".dm-gen .d-seg{grid-column:2;grid-row:2}",
        ".dm-go{grid-column:3;grid-row:2}",
        /* steps panel and outline */
        ".dm-work{flex:1;display:flex;min-width:0}",
        ".dm-left{width:300px;flex-shrink:0;display:flex;padding:0 0 10px 12px}",
        ".dm-steps{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;padding:7px 9px 9px;border:1px solid var(--line);background:var(--bg-2)}",
        ".dm-steps[hidden]{display:none}",
        ".dm-reset{display:inline-flex;align-items:center;gap:4px;padding:1px 4px;border-radius:var(--r-xs);font-size:11px;color:var(--ink-3)}",
        ".dm-reset:hover{color:var(--accent-ink)}",
        /* the step text keeps "->" as typed (no arrow ligature) and is small enough that a branch line fits on one line */
        '.dm-ta{flex:1;display:block;width:100%;min-height:150px;resize:none;padding:7px 9px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--panel);color:var(--ink);font-size:11.5px;line-height:1.65;tab-size:2;font-feature-settings:"calt" 0}',
        ".dm-syntax{display:grid;grid-template-columns:auto minmax(0,1fr);gap:2px 8px;font-size:11px;line-height:1.45;color:var(--ink-3)}",
        ".dm-syntax code{font-family:var(--font-mono);font-size:10.5px;color:var(--ink-2);white-space:pre}",
        ".dm-olist{flex:1;min-height:150px;display:flex;flex-direction:column;gap:1px;padding:4px;overflow:auto;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--panel)}",
        ".dm-orow{display:flex;align-items:center;gap:6px;width:100%;padding:3px 6px;border-radius:var(--r-xs);font-size:12px;color:var(--ink-2)}",
        ".dm-orow:hover{background:var(--panel-2)}",
        ".dm-orow[aria-pressed=true]{background:var(--accent-soft);color:var(--accent-ink)}",
        ".dm-orow[data-depth='0']{font-weight:600;color:var(--ink)}",
        ".dm-orow[data-depth='1']{padding-left:18px}",
        ".dm-orow[data-depth='2']{padding-left:32px}",
        ".dm-orow>span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
        /* toolbar */
        ".dm-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;padding:9px 12px 8px}",
        ".dm-themes{display:inline-flex;flex-wrap:wrap;align-items:center;gap:4px;padding:3px 6px}",
        ".dm-themes .d-btn{margin-left:6px}",
        ".dm-sw{display:inline-flex;align-items:center;gap:5px;padding:3px 4px;border-radius:var(--r-full);font-size:11.5px;color:var(--ink-2)}",
        ".dm-sw i{width:14px;height:14px;border-radius:50%;background:color-mix(in oklab,var(--c) 72%,var(--panel));box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--c) 80%,var(--ink))}",
        ".dm-sw span{display:none}",
        ".dm-sw:hover{background:var(--panel-2)}",
        ".dm-sw[aria-pressed=true]{padding-right:9px;background:var(--panel);color:var(--ink);box-shadow:inset 0 0 0 1px var(--line)}",
        ".dm-sw[aria-pressed=true] span{display:inline}",
        ".dm-pub{position:relative;display:inline-flex;align-items:center;gap:6px;margin-left:auto;padding:3px 6px}",
        ".dm-live{padding:5px 10px;font-size:11.5px}",
        ".dm-menu{position:absolute;right:6px;top:calc(100% + 3px);z-index:5;min-width:236px;padding:4px;background:var(--panel);border:1px solid var(--line);border-radius:var(--r-md);box-shadow:var(--shadow-3)}",
        ".dm-menu button{display:flex;align-items:baseline;gap:10px;width:100%;padding:5px 8px;border-radius:var(--r-sm);font-size:12px;white-space:nowrap}",
        ".dm-menu button:hover{background:var(--panel-2)}",
        ".dm-menu .d-muted{margin-left:auto;font-size:11px}",
        /* canvas */
        ".dm-stage{flex:1;position:relative;display:flex;min-width:0;margin:0 12px 10px 10px}",
        ".dm-canvas{flex:1;min-width:0;height:372px;display:flex;overflow:auto;padding:6px;border:1px solid var(--line);background-color:var(--bg-2);background-image:radial-gradient(var(--line) 1px,transparent 1px);background-size:16px 16px}",
        ".dm-sheet{position:relative;width:100%;margin:auto}",
        ".dm-svg{display:block;width:100%;height:auto}",
        ".dm-shape{fill:color-mix(in oklab,var(--dm-c) 15%,var(--panel));stroke:color-mix(in oklab,var(--dm-c) 62%,var(--panel));stroke-width:1.4}",
        ".dm-node--decision>.dm-shape{fill:color-mix(in oklab,var(--dm-c2) 22%,var(--panel));stroke:color-mix(in oklab,var(--dm-c2) 72%,var(--panel))}",
        ".dm-node--term>.dm-shape{fill:color-mix(in oklab,var(--dm-c) 32%,var(--panel));stroke-width:1.8}",
        ".dm-node--root>.dm-shape{fill:color-mix(in oklab,var(--dm-c) 34%,var(--panel));stroke:color-mix(in oklab,var(--dm-c) 72%,var(--panel));stroke-width:1.8}",
        ".dm-node--leaf>.dm-shape{fill:color-mix(in oklab,var(--dm-c2) 12%,var(--panel));stroke:color-mix(in oklab,var(--dm-c2) 55%,var(--panel))}",
        ".dm-node.dm-fresh>.dm-shape{stroke:var(--accent);stroke-dasharray:4 3}",
        ".dm-node.dm-sel>.dm-shape{stroke:var(--accent);stroke-width:2.4;stroke-dasharray:none}",
        ".dm-ntext{font-size:11.5px;font-weight:500;fill:var(--ink)}",
        ".dm-node--root .dm-ntext{font-size:12px;font-weight:700}",
        ".dm-node--leaf .dm-ntext{font-size:11px}",
        ".dm-edge{fill:none;stroke:color-mix(in oklab,var(--dm-c) 38%,var(--ink-3));stroke-width:1.4;stroke-linejoin:round}",
        ".dm-head{fill:color-mix(in oklab,var(--dm-c) 38%,var(--ink-3))}",
        ".dm-elabel{font-size:10px;font-weight:600;fill:var(--ink-2);paint-order:stroke;stroke:var(--bg-2);stroke-width:4px;stroke-linejoin:round}",
        ".dm-newtag rect{fill:var(--accent)}",
        ".dm-newtag text{font-size:8.5px;font-weight:700;fill:var(--accent-fg)}",
        ".dm-hit{position:absolute;border-radius:8px}",
        ".dm-hit:hover{box-shadow:0 0 0 2px var(--accent-glow)}",
        ".dm-psvg{color:var(--accent)}",
        ".dm-psvg__bg{fill:var(--panel);stroke:var(--line);stroke-width:1}",
        ".dm-psvg__text{font-size:10.5px;font-weight:500;fill:var(--ink)}",
        ".dm-pophit{border-radius:6px}",
        ".dm-pophit:hover{box-shadow:0 0 0 2px var(--accent)}",
        ".dm-note{position:absolute;right:8px;bottom:8px;z-index:3;max-width:calc(100% - 16px);background:var(--panel);box-shadow:var(--shadow-2)}",
        ".dm-note>span{overflow:hidden;text-overflow:ellipsis}",
        "button.dm-note{cursor:pointer}",
        "button.dm-note:hover{border-color:var(--accent);color:var(--accent-ink)}",
        ".dm-more{position:absolute;left:8px;bottom:8px;z-index:3;background:var(--panel)}",
        ".dm-blank{margin:auto}",
        ".dm-keys{display:flex;flex-wrap:wrap;justify-content:center;gap:4px 12px;margin-top:4px}",
        "@container demo (min-width:860px){.dm-sw span{display:inline}.dm-sw{padding-right:9px}}",
        "@container demo (max-width:760px){.dm-gen{grid-template-columns:minmax(0,1fr) auto}.dm-gl1{grid-column:1/3}.dm-gl2{grid-column:1/3;grid-row:3;margin-top:3px}.dm-gen .d-seg{grid-column:1/3;grid-row:4;flex-wrap:wrap;justify-self:start}.dm-go{grid-column:2}}",
        "@container demo (max-width:560px){.dm-work{display:contents}.dm-left{order:1;width:auto;padding:10px 12px 0}.dm-tools{order:2;padding-top:10px}.dm-stage{order:3;flex:none;margin-left:12px}.dm-ta{flex:none;height:172px}.dm-olist{flex:none;height:226px}.dm-canvas{height:330px}}",
    ].join("")
);

/* Diagram type, as the describe box lists them; this sample draws the first three. */
const TYPES = ["auto", "mindmap", "flowchart", "org_chart", "tree"];
const MIND_MAP = 1;
const FLOWCHART = 2;
/* Five of the app's ten themes: name, main colour, second colour. */
const THEMES: [string, string, string][] = [
    ["default", "var(--accent)", "var(--accent)"],
    ["mono", "var(--ink)", "var(--ink-3)"],
    ["ocean", "var(--info)", "var(--hue-teal)"],
    ["sunset", "var(--warn)", "var(--hue-magenta)"],
    ["forest", "var(--ok)", "var(--ok)"],
];
const OCEAN = 2;
/* The export formats are names, the same in every language; their hints are words. */
const EXPORTS: [string, string][] = [
    ["PNG", "png"],
    ["SVG", "svg"],
    ["PDF", "pdf"],
    ["JSON", "json"],
    ["Markdown", "markdown"],
    ["Mermaid", "mermaid"],
];
const PARTS = ["generate", "steps", "expand", "theme", "publish"];

/* The mind map: a root, four main topics, and what Expand with AI adds under each. */
const BRANCHES = ["receive", "stock", "pack", "ship"];
const ADDS: Record<string, string[]> = {
    receive: ["confirm", "notify"],
    stock: ["reserve"],
    pack: ["label", "weigh"],
    ship: ["email", "close"],
};
const EXPAND_AT = "ship";

const NODE_W = 168;
const COL_GAP = 46;
const GAP = 13;
const PAD = 6;
const LANE = 9;
const MAX = 40;
/** A branch label longer than this is not a label: `Note: call them first` is a step. */
const MAX_LABEL = 32;
const ROOT_W = 96;
const BRANCH_W = 132;
const LEAF_W = 124;
const MAP_GAP = 22;
const BLOCK_GAP = 18;
/** The menu a selected mind map topic opens, drawn in the diagram's own units so it scales with it. */
const POP_H = 22;
const POP_ROOM = POP_H + 8;

/* ── Text that fits a box: about how wide a string is, in average letters ── */
function weight(ch: string): number {
    return (ch.codePointAt(0) ?? 0) > 0x2e7f
        ? 1.9
        : /[A-Z@%&mw]/.test(ch)
          ? 1.3
          : /[ilj.,:;'|!\s-]/.test(ch)
            ? 0.6
            : 1;
}
function units(s: string): number {
    let n = 0;
    for (const ch of Array.from(s)) n += weight(ch);
    return n;
}
function cut(s: string, limit: number): string {
    if (units(s) <= limit) return s;
    let out = "";
    let n = 0;
    for (const ch of Array.from(s)) {
        n += weight(ch);
        if (n > limit - 1) break;
        out += ch;
    }
    return out.replace(/\s+$/, "") + "…";
}
/** Words, or for text without spaces (Chinese) its characters. */
function words(label: string): { parts: string[]; join: string } {
    return /\s/.test(label.trim())
        ? { parts: label.split(/\s+/), join: " " }
        : { parts: Array.from(label), join: "" };
}
/** One line when it fits `one`; otherwise two lines of `two`, the second cut with an ellipsis. */
function fit(label: string, one: number, two: number): string[] {
    if (units(label) <= one) return [label];
    const { parts, join } = words(label);
    let first = "";
    let k = 0;
    while (k < parts.length) {
        const part = parts[k] ?? "";
        const next = first ? first + join + part : part;
        if (units(next) > two) break;
        first = next;
        k++;
    }
    if (!first) return [cut(label, two)];
    const rest = parts.slice(k).join(join);
    return rest ? [first, cut(rest, two)] : [first];
}

/* ── The step language → boxes ── */
/** How labels are compared: an arrow to `check stock` finds `Check stock`. */
function normalize(label: string): string {
    return label
        .trim()
        .replace(/\s+/g, " ")
        .replace(/[?？.。!！:：]+$/u, "")
        .trim()
        .toLowerCase();
}
/** `words -> target`: the last arrow on the line wins. */
function splitArrow(s: string): { head: string; target: string | null } {
    const all = Array.from(s.matchAll(/-+>|→/g));
    const last = all[all.length - 1];
    if (last?.index == null) return { head: s.trim(), target: null };
    const head = s.slice(0, last.index).trim();
    const target = s.slice(last.index + last[0].length).trim();
    return { head, target: target.length ? target : null };
}
function flowNode(
    id: number,
    src: number,
    label: string,
    owner: FlowNode | null,
    branch: string | null
): FlowNode {
    const kind: FlowKind = /^(start|end|开始|结束)$/i.test(label)
        ? "term"
        : /[?？]$/.test(label)
          ? "decision"
          : "step";
    return {
        key: "n" + String(id),
        label,
        shape: kind,
        lines: [],
        w: 0,
        h: 0,
        x: 0,
        y: 0,
        cx: 0,
        cy: 0,
        id,
        src,
        col: 0,
        kind,
        end: /^(end|结束)$/i.test(label),
        branch,
        owner,
        branches: [],
        exits: [],
        onward: null,
        want: null,
        to: null,
        apart: false,
        row: 0,
    };
}
function parse(text: string): { nodes: FlowNode[]; dropped: number } {
    const nodes: FlowNode[] = [];
    let dropped = 0;
    let current: FlowNode | null = null;
    let apart = false;
    text.split(/\r?\n/).forEach((raw, src) => {
        const body = raw.trim();
        if (!body) {
            if (current) apart = true;
            current = null;
            return;
        }
        const lead = /^[ \t]*/.exec(raw)?.[0] ?? "";
        const indented = lead.includes("\t") || lead.length >= 2;
        const { head, target } = splitArrow(body);
        const want = target ? normalize(target) : null;
        if (indented && current) {
            const at: FlowNode = current;
            if (at.kind === "decision") {
                const colon = head.search(/[:：]/);
                const said = colon >= 0 && colon <= MAX_LABEL ? head.slice(0, colon).trim() : null;
                const label = said?.length ? said : null;
                const text = colon >= 0 && colon <= MAX_LABEL ? head.slice(colon + 1).trim() : head;
                if (text) {
                    if (nodes.length >= MAX) {
                        dropped++;
                        return;
                    }
                    // A decision's first two branches are drawn as branches; any more are plain steps.
                    const n = flowNode(
                        nodes.length,
                        src,
                        text,
                        at.branches.length < 2 ? at : null,
                        at.branches.length < 2 ? label : null
                    );
                    n.want = want;
                    if (n.owner) at.branches.push(n);
                    nodes.push(n);
                } else if (want) at.exits.push({ label, want, to: null });
                else if (label) at.onward = label;
                return;
            }
            if (!head && want) {
                at.want = want;
                return;
            }
        }
        if (!head) {
            if (want && current) current.want = want;
            return;
        }
        if (nodes.length >= MAX) {
            dropped++;
            return;
        }
        const n = flowNode(nodes.length, src, head, null, null);
        n.want = want;
        n.apart = apart;
        apart = false;
        nodes.push(n);
        current = n;
    });
    const byLabel = new Map<string, FlowNode>();
    nodes.forEach(n => {
        const k = normalize(n.label);
        if (!byLabel.has(k)) byLabel.set(k, n);
    });
    nodes.forEach(n => {
        const to = n.want == null ? undefined : byLabel.get(n.want);
        if (to && to !== n) n.to = to;
        n.exits.forEach(x => {
            x.to = byLabel.get(x.want) ?? null;
        });
        if (n.kind === "decision")
            n.branches.forEach((b, i) => {
                b.col = i === 1 ? 1 : 0;
            });
    });
    return { nodes, dropped };
}
/** The fallback: every line is a plain step, top to bottom. */
function plain(text: string): { nodes: FlowNode[]; dropped: number } {
    const nodes: FlowNode[] = [];
    text.split(/\r?\n/).forEach((raw, src) => {
        const line = raw.trim();
        if (line && nodes.length < MAX) {
            const n = flowNode(nodes.length, src, line, null, null);
            n.kind = "step";
            n.shape = "step";
            n.end = false;
            nodes.push(n);
        }
    });
    return { nodes, dropped: 0 };
}

/* ── Boxes → positions and arrows. Main column down the page, a second branch to the right. ── */
function flowPlan(nodes: FlowNode[], dropped: number): Plan {
    const main: FlowNode[] = [];
    const right: FlowNode[] = [];
    const rightAt: Record<number, true> = {};
    const rowH: number[] = [];
    nodes.forEach(n => {
        const dec = n.kind === "decision";
        n.lines = fit(n.label, dec ? 17 : 23, dec ? 15 : 23);
        const two = n.lines.length > 1;
        n.w = NODE_W;
        n.h = dec ? (two ? 62 : 42) : two ? 37 : 25;
        if (n.col === 0) {
            n.row = main.length;
            main.push(n);
        }
    });
    nodes.forEach(n => {
        if (n.col !== 1 || !n.owner) return;
        n.row = n.owner.row;
        right.push(n);
        rightAt[n.row] = true;
    });
    nodes.forEach(n => {
        rowH[n.row] = Math.max(rowH[n.row] ?? 0, n.h);
    });

    /* A branch can run straight to its target when nothing sits in its way; otherwise it takes a lane at the side. */
    function clear(b: FlowNode, t: FlowNode): boolean {
        if (t.col !== 0 || t.row === b.row || rightAt[t.row]) return false;
        for (let r = Math.min(t.row, b.row) + 1; r < Math.max(t.row, b.row); r++)
            if (rightAt[r]) return false;
        return true;
    }
    const flows: { a: FlowNode; b: FlowNode; label: string }[] = [];
    const jumps: Jump[] = [];
    main.forEach((a, r) => {
        const next = main[r + 1];
        if (a.to && a.to !== next) jumps.push({ a, b: a.to, side: "L", lane: 0, label: "" });
        else if (next && !next.apart && (a.to === next || !a.end))
            flows.push({
                a,
                b: next,
                label:
                    next.owner === a
                        ? (next.branch ?? "")
                        : a.kind === "decision" && !a.branches.length
                          ? (a.onward ?? "")
                          : "",
            });
        a.exits.forEach(x => {
            if (x.to && x.to !== a)
                jumps.push({ a, b: x.to, side: "R", lane: 0, label: x.label ?? "" });
        });
    });
    right.forEach(b => {
        const d = b.owner;
        if (!d || b.end) return;
        const first = d.branches[0];
        const t = b.to ?? main[(first && first.col === 0 ? first.row : d.row) + 1];
        if (t && t !== b)
            jumps.push({ a: b, b: t, side: clear(b, t) ? "D" : "R", lane: 0, label: "" });
    });
    let nL = 0;
    let nR = 0;
    jumps.forEach(j => {
        if (j.side === "L") j.lane = nL++;
        else if (j.side === "R") j.lane = nR++;
    });

    const x0 = PAD + (nL ? 8 + nL * LANE : 0);
    const x1 = x0 + NODE_W + COL_GAP;
    const W =
        (right.length || nR
            ? x1 + (right.length ? NODE_W : 0) + (nR ? 8 + nR * LANE : 0)
            : x0 + NODE_W) + PAD;
    /* an arrow that comes over the top of the first row needs a little room above it */
    const over = jumps.some(
        j => j.b.row === 0 && (j.side === "R" || (j.side === "L" && j.b.col === 1))
    );
    let y = PAD + (over ? 9 : 0);
    const rowY: number[] = [];
    for (let r = 0; r < rowH.length; r++) {
        rowY[r] = y;
        y += (rowH[r] ?? 0) + GAP;
    }
    const H = (rowH.length ? y - GAP : PAD) + PAD;
    nodes.forEach(n => {
        n.x = n.col ? x1 : x0;
        n.y = (rowY[n.row] ?? 0) + ((rowH[n.row] ?? 0) - n.h) / 2;
        n.cx = n.x + n.w / 2;
        n.cy = n.y + n.h / 2;
    });

    const edges: Edge[] = [];
    flows.forEach(f => {
        edges.push({
            a: f.a,
            b: f.b,
            pts: [
                [f.a.cx, f.a.y + f.a.h],
                [f.b.cx, f.b.y],
            ],
            label: f.label,
            lx: f.a.cx + 7,
            ly: (f.a.y + f.a.h + f.b.y) / 2 + 3.5,
            anchor: "start",
        });
    });
    right.forEach(b => {
        const d = b.owner;
        if (!d) return;
        edges.push({
            a: d,
            b,
            pts: [
                [d.x + d.w, d.cy],
                [b.x, b.cy],
            ],
            label: b.branch ?? "",
            lx: (d.x + d.w + b.x) / 2,
            ly: d.cy - 5,
            anchor: "middle",
        });
    });
    jumps.forEach(j => {
        const a = j.a;
        const t = j.b;
        const gapY = Math.max(2, t.y - GAP / 2); // the space above the target's row
        let pts: [number, number][];
        if (j.side === "D")
            pts = [
                [a.cx, t.row < a.row ? a.y : a.y + a.h],
                [a.cx, t.cy],
                [t.x + t.w, t.cy],
            ];
        else if (j.side === "L") {
            const lx = x0 - 8 - j.lane * LANE;
            pts =
                t.col === 0
                    ? [
                          [a.x, a.cy],
                          [lx, a.cy],
                          [lx, t.cy],
                          [t.x, t.cy],
                      ]
                    : [
                          [a.x, a.cy],
                          [lx, a.cy],
                          [lx, gapY],
                          [t.cx, gapY],
                          [t.cx, t.y],
                      ];
        } else {
            const rx = x1 + (right.length ? NODE_W : 0) + 8 + j.lane * LANE;
            pts = [
                [a.x + a.w, a.cy],
                [rx, a.cy],
                [rx, gapY],
                [t.cx, gapY],
                [t.cx, t.y],
            ];
        }
        edges.push({
            a,
            b: t,
            pts,
            label: j.label,
            lx: a.x + a.w + 6,
            ly: a.cy - 5,
            anchor: "start",
        });
    });
    if (!isFinite(W) || !isFinite(H) || W <= 0 || H <= 0) throw new Error("layout");
    return { boxes: nodes, edges, W, H, dropped, mode: "flow" };
}
function flowModel(text: string): Plan {
    try {
        const p = parse(text);
        return flowPlan(p.nodes, p.dropped);
    } catch {
        const p = plain(text);
        return flowPlan(p.nodes, p.dropped);
    }
}

/* ── The mind map, as a tree from left to right (one of the app's layouts) ── */
function mapPlan(topics: Topic[], label: (id: string) => string): Plan {
    const boxes: Box[] = [];
    const edges: Edge[] = [];
    const xs = [PAD, PAD + ROOT_W + MAP_GAP, PAD + ROOT_W + MAP_GAP + BRANCH_W + MAP_GAP];
    const widths = [ROOT_W, BRANCH_W, LEAF_W];
    const make = (t: Topic): Box => {
        const w = widths[t.depth] ?? LEAF_W;
        const room = (w - 16) / 6.6;
        const lines = fit(label(t.id), room, room);
        const two = lines.length > 1;
        return {
            key: t.id,
            label: label(t.id),
            shape: t.depth === 0 ? "root" : t.depth === 1 ? "branch" : "leaf",
            lines,
            w,
            h: t.depth === 0 ? (two ? 44 : 32) : two ? 37 : 25,
            x: xs[t.depth] ?? 0,
            y: 0,
            cx: 0,
            cy: 0,
        };
    };
    const byId = new Map<string, Box>();
    topics.forEach(t => byId.set(t.id, make(t)));
    // Every main topic keeps room for two subtopics, so nothing moves when they
    // arrive, and room above it for the menu a selected topic opens.
    const room = 25 * 2 + 8;
    let y = PAD + POP_ROOM - 16;
    topics
        .filter(t => t.depth === 1)
        .forEach(t => {
            const b = byId.get(t.id);
            if (!b) return;
            const kids = topics
                .filter(k => k.parent === t.id)
                .map(k => byId.get(k.id))
                .filter((k): k is Box => !!k);
            const kidsH = kids.reduce((s, k) => s + k.h, 0) + Math.max(0, kids.length - 1) * 8;
            const blockH = Math.max(b.h, kidsH, room);
            b.y = y + (blockH - b.h) / 2;
            let ky = y + (blockH - kidsH) / 2;
            kids.forEach(k => {
                k.y = ky;
                ky += k.h + 8;
            });
            y += blockH + BLOCK_GAP;
        });
    const H = Math.max(y - BLOCK_GAP, 60) + PAD;
    const W = PAD + ROOT_W + MAP_GAP + BRANCH_W + MAP_GAP + LEAF_W + PAD;
    topics.forEach(t => {
        const b = byId.get(t.id);
        if (!b) return;
        if (t.depth === 0) b.y = (H - b.h) / 2;
        b.cx = b.x + b.w / 2;
        b.cy = b.y + b.h / 2;
        boxes.push(b);
        const p = t.parent == null ? undefined : byId.get(t.parent);
        if (p)
            edges.push({
                a: p,
                b,
                pts: [
                    [p.x + p.w, p.cy],
                    [b.x, b.cy],
                ],
                curve: true,
                label: "",
                lx: 0,
                ly: 0,
                anchor: "start",
            });
    });
    return { boxes, edges, W, H, dropped: 0, mode: "map" };
}

/* ── Drawing. Every label goes through esc(). ── */
function r1(v: number): string {
    return String(Math.round(v * 10) / 10);
}
function pct(v: number, of: number): string {
    return r1((v / of) * 100) + "%";
}
interface DrawOptions {
    mid: string;
    shown: number | null;
    sel: string | null;
    fresh: string[];
    pop: string | null;
    newTag: string;
    aria: string;
    /** The menu over a selected mind map topic. */
    menu: PopBox | null;
}
interface PopBox {
    label: string;
    x: number;
    y: number;
    w: number;
    h: number;
}
/** Where the menu of a selected topic goes: just above it, inside its own column. */
function popBox(n: Box, label: string): PopBox {
    const w = Math.min(units(label) * 5.8 + 32, n.w + MAP_GAP - 4);
    return { label, x: n.x, y: n.y - 4 - POP_H, w, h: POP_H };
}
function popSvg(p: PopBox, fade: boolean): string {
    return (
        '<g class="dm-psvg' +
        (fade ? " d-fade" : "") +
        '"><rect class="dm-psvg__bg" x="' +
        r1(p.x) +
        '" y="' +
        r1(p.y) +
        '" width="' +
        r1(p.w) +
        '" height="' +
        r1(p.h) +
        '" rx="6"/><g transform="translate(' +
        r1(p.x + 8) +
        " " +
        r1(p.y + 5) +
        ')">' +
        LSIcon("sparkles", 12) +
        '</g><text class="dm-psvg__text" x="' +
        r1(p.x + 25) +
        '" y="' +
        r1(p.y + 14.8) +
        '">' +
        esc(p.label) +
        "</text></g>"
    );
}
function boxSvg(n: Box, o: DrawOptions): string {
    const fresh = o.fresh.includes(n.key);
    let s =
        '<g class="dm-node dm-node--' +
        n.shape +
        (o.sel === n.key ? " dm-sel" : "") +
        (fresh ? " dm-fresh" : "") +
        (o.pop === n.key ? " d-fade" : "") +
        '">';
    if (n.shape === "decision")
        s +=
            '<polygon class="dm-shape" points="' +
            [n.cx, n.y, n.x + n.w, n.cy, n.cx, n.y + n.h, n.x, n.cy].map(r1).join(" ") +
            '"/>';
    else {
        const rx = n.shape === "term" || n.shape === "root" ? n.h / 2 : n.shape === "leaf" ? 6 : 7;
        s +=
            '<rect class="dm-shape" x="' +
            r1(n.x) +
            '" y="' +
            r1(n.y) +
            '" width="' +
            r1(n.w) +
            '" height="' +
            r1(n.h) +
            '" rx="' +
            r1(rx) +
            '"/>';
    }
    /* the nested viewport clips a label to its box, whatever was typed */
    s +=
        '<svg x="' +
        r1(n.x) +
        '" y="' +
        r1(n.y) +
        '" width="' +
        r1(n.w) +
        '" height="' +
        r1(n.h) +
        '"><text class="dm-ntext" text-anchor="middle">';
    const top = n.h / 2 + 4 - (n.lines.length - 1) * 6.5;
    n.lines.forEach((ln, k) => {
        s += '<tspan x="' + r1(n.w / 2) + '" y="' + r1(top + k * 13) + '">' + esc(ln) + "</tspan>";
    });
    s += "</text></svg>";
    if (fresh) {
        const tw = Math.max(28, units(o.newTag) * 6 + 12);
        s +=
            '<g class="dm-newtag"><rect x="' +
            r1(n.x + n.w - tw - 6) +
            '" y="' +
            r1(n.y - 6) +
            '" width="' +
            r1(tw) +
            '" height="12" rx="6"/><text x="' +
            r1(n.x + n.w - 6 - tw / 2) +
            '" y="' +
            r1(n.y + 3) +
            '" text-anchor="middle">' +
            esc(o.newTag) +
            "</text></g>";
    }
    return s + "</g>";
}
function svgOf(m: Plan, o: DrawOptions): string {
    const visible = new Set(
        m.boxes.filter((_, i) => o.shown == null || i < o.shown).map(b => b.key)
    );
    let s =
        '<svg class="dm-svg" viewBox="0 0 ' +
        r1(m.W) +
        " " +
        r1(m.H) +
        '" role="img" aria-label="' +
        esc(o.aria) +
        '">';
    s +=
        '<defs><marker id="' +
        o.mid +
        '" viewBox="0 0 8 8" refX="7.4" refY="4" markerWidth="7" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto"><path class="dm-head" d="M0.6 0.8 7.6 4 0.6 7.2z"/></marker></defs>';
    m.edges.forEach(e => {
        if (!visible.has(e.a.key) || !visible.has(e.b.key)) return;
        const first = e.pts[0];
        const last = e.pts[e.pts.length - 1];
        if (!first || !last) return;
        if (e.curve) {
            const mx = (first[0] + last[0]) / 2;
            s +=
                '<path class="dm-edge" d="M' +
                r1(first[0]) +
                " " +
                r1(first[1]) +
                " C" +
                r1(mx) +
                " " +
                r1(first[1]) +
                " " +
                r1(mx) +
                " " +
                r1(last[1]) +
                " " +
                r1(last[0]) +
                " " +
                r1(last[1]) +
                '"/>';
            return;
        }
        s +=
            '<path class="dm-edge" marker-end="url(#' +
            o.mid +
            ')" d="M' +
            e.pts.map(p => r1(p[0]) + " " + r1(p[1])).join(" L") +
            '"/>';
        if (e.label)
            s +=
                '<text class="dm-elabel" x="' +
                r1(e.lx) +
                '" y="' +
                r1(e.ly) +
                '" text-anchor="' +
                e.anchor +
                '">' +
                esc(e.label) +
                "</text>";
    });
    m.boxes.forEach(b => {
        if (visible.has(b.key)) s += boxSvg(b, o);
    });
    if (o.menu) s += popSvg(o.menu, o.pop === "sel");
    return s + "</svg>";
}

let seq = 0;

const sample: Sample = {
    steps: 5,
    mount: function (root, opts) {
        const t = opts.t;
        seq += 1;
        const uid = "dm" + String(seq);
        const tl = D.timeline();
        const example = t("steps.example");
        const st: {
            step: number;
            mode: Mode;
            text: string;
            type: number;
            theme: number;
            sel: string | null;
            /** Subtopics in the mind map, by id. */
            added: string[];
            /** What the mind map had before the last Expand with AI. */
            before: string[];
            fresh: string[];
            kept: boolean;
            thinking: string | null;
            /** The topic the last Expand with AI was on: its menu has done its job. */
            done: string | null;
            shown: number | null;
            pop: string | null;
            published: boolean;
            menu: boolean;
            plan: Plan | null;
        } = {
            step: 1,
            mode: "flow",
            text: example,
            type: FLOWCHART,
            theme: 0,
            sel: null,
            added: [],
            before: [],
            fresh: [],
            kept: false,
            thinking: null,
            done: null,
            shown: null,
            pop: null,
            published: false,
            menu: false,
            plan: null,
        };
        const frame = D.frame(root, { icon: "network", title: t("app.title") });
        const toast = R.toast;

        function topicLabel(id: string): string {
            return t("map." + id);
        }
        function topics(): Topic[] {
            const out: Topic[] = [{ id: "root", parent: null, depth: 0 }];
            BRANCHES.forEach(b => {
                out.push({ id: b, parent: "root", depth: 1 });
                (ADDS[b] ?? []).forEach(k => {
                    if (st.added.includes(k)) out.push({ id: k, parent: b, depth: 2 });
                });
            });
            return out;
        }
        function model(): Plan {
            return st.mode === "map" ? mapPlan(topics(), topicLabel) : flowModel(st.text);
        }

        /* ── Describe bar ── */
        const prompt = h("input.d-input", {
            type: "text",
            id: uid + "-p",
            autocomplete: "off",
            placeholder: t("generate.placeholder"),
        }) as HTMLInputElement;
        prompt.value = t("generate.prompt");
        const typeSeg = h("div.d-seg", { role: "group", "aria-labelledby": uid + "-t" });
        const gen = h("div.dm-gen", { "data-part": "generate" }, [
            h("label.d-label.dm-gl1", { for: uid + "-p", text: t("generate.label") }),
            h("span.d-label.dm-gl2", { id: uid + "-t", text: t("generate.kindLabel") }),
            prompt,
            typeSeg,
            h("button.d-btn.d-btn--primary.dm-go", {
                type: "button",
                html: LSIcon("sparkles", 13) + "<span>" + esc(t("generate.generate")) + "</span>",
                onclick: function () {
                    generate(true);
                },
            }),
        ]);
        function paintTypes(): void {
            typeSeg.textContent = "";
            TYPES.forEach((k, i) => {
                typeSeg.appendChild(
                    h("button", {
                        type: "button",
                        "aria-pressed": st.type === i ? "true" : "false",
                        text: t("generate.kinds." + k),
                        onclick: function () {
                            st.type = i;
                            paintTypes();
                        },
                    })
                );
            });
        }

        /* ── Steps panel (flowchart) and outline (mind map) ── */
        const status = h("span.d-muted.d-small", { "aria-live": "polite" });
        const ta = h("textarea.dm-ta", {
            id: uid + "-s",
            spellcheck: "false",
            autocomplete: "off",
            autocapitalize: "sentences",
            "aria-describedby": uid + "-syntax",
            oninput: function () {
                tl.cancel();
                st.text = ta.value;
                st.sel = null;
                st.shown = null;
                redraw();
            },
        }) as HTMLTextAreaElement;
        const syntax = h("div.dm-syntax", { id: uid + "-syntax" }, [
            h("code", { text: t("steps.syntax.decisionCode") }),
            h("span", { text: t("steps.syntax.decision") }),
            h("code", { text: t("steps.syntax.branchCode") }),
            h("span", { text: t("steps.syntax.branch") }),
            h("code", { text: t("steps.syntax.jumpCode") }),
            h("span", { text: t("steps.syntax.jump") }),
        ]);
        const steps = h("div.dm-steps", { "data-part": "steps" }, [
            h("div.d-row", null, [
                h("label.d-label", { for: uid + "-s", text: t("steps.title") }),
                status,
                h("span.d-grow"),
                h("button.dm-reset", {
                    type: "button",
                    html:
                        LSIcon("rotate-ccw", 11) +
                        "<span>" +
                        esc(t("steps.useExample")) +
                        "</span>",
                    onclick: function () {
                        tl.cancel();
                        clearEdit();
                        setText(example);
                        redraw();
                        paintTools();
                    },
                }),
            ]),
            ta,
            syntax,
        ]);
        const olist = h("div.dm-olist", { role: "group", "aria-label": t("outline.title") });
        const outline = h("div.dm-steps", { hidden: true }, [
            h("div.d-row", null, [h("span.d-label", { text: t("outline.title") })]),
            olist,
        ]);

        /* ── Toolbar: look and present, export and add to sources ── */
        const themes = h("div.dm-themes", {
            "data-part": "theme",
            role: "group",
            "aria-label": t("tools.theme"),
        });
        const pub = h("div.dm-pub", { "data-part": "publish" });
        const tools = h("div.dm-tools", null, [themes, pub]);
        const canvas = h("div.dm-canvas", {
            "data-part": "expand",
            tabindex: "0",
            role: "group",
            "aria-label": t("canvas.label"),
        });
        const stage = h("div.dm-stage", null, [canvas]);
        const sheet = h("div.dm-sheet");
        let notes: HTMLElement[] = [];

        frame.body.appendChild(
            h("div.dm-main", null, [
                gen,
                tools,
                h("div.dm-work", null, [h("div.dm-left", null, [steps, outline]), stage]),
            ])
        );

        function ring(): void {
            D.focus(root, PARTS[st.step]);
        }
        function setText(text: string): void {
            st.text = text;
            ta.value = text;
        }
        function clearEdit(): void {
            st.sel = null;
            st.fresh = [];
            st.kept = false;
            st.before = [];
            st.thinking = null;
            st.done = null;
            st.shown = null;
            st.pop = null;
            st.published = false;
            st.menu = false;
        }
        function applyTheme(): void {
            const th = THEMES[st.theme] ?? THEMES[0];
            if (!th) return;
            canvas.style.setProperty("--dm-c", th[1]);
            canvas.style.setProperty("--dm-c2", th[2]);
        }
        function paintTools(): void {
            themes.textContent = "";
            THEMES.forEach((th, i) => {
                const name = t("tools.themes." + th[0]);
                themes.appendChild(
                    h(
                        "button.dm-sw",
                        {
                            type: "button",
                            title: name,
                            "aria-label": t("tools.themeAria", { name: name }),
                            "aria-pressed": st.theme === i ? "true" : "false",
                            style: "--c:" + th[1],
                            onclick: function () {
                                tl.cancel();
                                st.theme = i;
                                applyTheme();
                                paintTools();
                            },
                        },
                        [h("i"), h("span", { text: name })]
                    )
                );
            });
            themes.appendChild(
                h("button.d-btn", {
                    type: "button",
                    html:
                        LSIcon("presentation", 13) + "<span>" + esc(t("tools.present")) + "</span>",
                    onclick: function () {
                        toast(t("tools.presentNote"));
                    },
                })
            );
            pub.textContent = "";
            pub.appendChild(
                h("button.d-btn", {
                    type: "button",
                    "aria-haspopup": "menu",
                    "aria-expanded": st.menu ? "true" : "false",
                    html:
                        LSIcon("download", 13) +
                        "<span>" +
                        esc(t("tools.export")) +
                        "</span>" +
                        LSIcon("chevron-down", 12),
                    onclick: function () {
                        st.menu = !st.menu;
                        paintTools();
                    },
                })
            );
            pub.appendChild(
                st.published
                    ? h("span.d-badge.d-badge--ok.dm-live" + (st.pop === "pub" ? ".d-fade" : ""), {
                          role: "status",
                          html:
                              LSIcon("check", 12) +
                              "<span>" +
                              esc(t("tools.inSources")) +
                              "</span>",
                      })
                    : h("button.d-btn.d-btn--primary", {
                          type: "button",
                          html:
                              LSIcon("bookmark", 13) +
                              "<span>" +
                              esc(t("tools.addToSources")) +
                              "</span>",
                          onclick: function () {
                              tl.cancel();
                              st.published = true;
                              st.pop = "pub";
                              paintTools();
                              st.pop = null;
                              toast(t("tools.addToSourcesNote"));
                          },
                      })
            );
            if (st.menu)
                pub.appendChild(
                    h(
                        "div.dm-menu" + (st.pop === "menu" ? ".d-fade" : ""),
                        { role: "menu", "aria-label": t("tools.export") },
                        EXPORTS.map(x =>
                            h(
                                "button",
                                {
                                    type: "button",
                                    role: "menuitem",
                                    onclick: function () {
                                        st.menu = false;
                                        paintTools();
                                        toast(t("tools.exportNote", { format: x[0] }));
                                    },
                                },
                                [
                                    h("span", { text: x[0] }),
                                    h("span.d-muted", { text: t("tools.hints." + x[1]) }),
                                ]
                            )
                        )
                    )
                );
            ring();
        }

        /* ── Outline ── */
        function paintOutline(): void {
            olist.textContent = "";
            topics().forEach(tp => {
                olist.appendChild(
                    h(
                        "button.dm-orow",
                        {
                            type: "button",
                            "data-depth": tp.depth,
                            "aria-pressed": st.sel === tp.id ? "true" : "false",
                            onclick: function () {
                                tl.cancel();
                                st.thinking = null;
                                st.shown = null;
                                st.sel = st.sel === tp.id ? null : tp.id;
                                redraw();
                            },
                        },
                        [
                            h("span", { text: topicLabel(tp.id) }),
                            st.fresh.includes(tp.id)
                                ? h("span.d-badge.d-badge--accent", { text: t("canvas.new") })
                                : null,
                        ]
                    )
                );
            });
        }

        /* ── Canvas ── */
        function redraw(): void {
            const m = (st.plan = model());
            const count = m.boxes.length;
            steps.hidden = m.mode !== "flow";
            outline.hidden = m.mode !== "map";
            if (m.mode === "map") paintOutline();
            status.textContent = m.mode === "flow" ? t("steps.count", { count: count }) : "";
            if (st.sel != null && !m.boxes.some(b => b.key === st.sel)) st.sel = null;
            canvas.textContent = "";
            notes.forEach(n => {
                n.remove();
            });
            notes = [];
            if (!count) {
                // The app's empty board, with the keys that draw a chart on it.
                canvas.appendChild(
                    h("div.d-empty.dm-blank", null, [
                        h("span.d-h", { text: t("canvas.emptyTitle") }),
                        h("span.d-small", { text: t("canvas.emptyGhost") }),
                        h("span.d-small.dm-keys", null, [
                            keyHint("canvas.keys.next", "Tab"),
                            keyHint("canvas.keys.branch", "⇧Tab"),
                            keyHint("canvas.keys.decision", "?"),
                        ]),
                    ])
                );
                ring();
                return;
            }
            const shownCount = st.shown ?? count;
            const selIndex = m.boxes.findIndex(b => b.key === st.sel);
            const sel = selIndex >= 0 && selIndex < shownCount ? m.boxes[selIndex] : undefined;
            // A selected mind map topic opens its menu, Expand with AI; it closes once that has run.
            const menu =
                m.mode === "map" &&
                sel &&
                sel.shape !== "leaf" &&
                !st.thinking &&
                st.done !== sel.key
                    ? popBox(sel, t("canvas.expand"))
                    : null;
            sheet.textContent = "";
            sheet.style.maxWidth = String(Math.ceil(m.W)) + "px";
            sheet.insertAdjacentHTML(
                "beforeend",
                svgOf(m, {
                    mid: uid + "-arrow",
                    shown: st.shown,
                    sel: st.sel,
                    fresh: st.fresh,
                    pop: st.pop,
                    newTag: t("canvas.new"),
                    aria:
                        m.mode === "flow"
                            ? t("canvas.flowAria", { count: count })
                            : t("canvas.mapAria", { count: count }),
                    menu,
                })
            );
            m.boxes.forEach((b, i) => {
                if (st.shown != null && i >= st.shown) return;
                sheet.appendChild(
                    h("button.dm-hit", {
                        type: "button",
                        title: b.label,
                        "aria-label": t("canvas.select", { label: b.label }),
                        "aria-pressed": st.sel === b.key ? "true" : "false",
                        style:
                            "left:" +
                            pct(b.x, m.W) +
                            ";top:" +
                            pct(b.y, m.H) +
                            ";width:" +
                            pct(b.w, m.W) +
                            ";height:" +
                            pct(b.h, m.H),
                        onclick: function () {
                            tl.cancel();
                            st.shown = null;
                            st.thinking = null;
                            st.sel = st.sel === b.key ? null : b.key;
                            redraw();
                        },
                    })
                );
            });
            if (menu && sel)
                sheet.appendChild(
                    h("button.dm-hit.dm-pophit", {
                        type: "button",
                        title: menu.label,
                        "aria-label": menu.label,
                        style:
                            "left:" +
                            pct(menu.x, m.W) +
                            ";top:" +
                            pct(menu.y, m.H) +
                            ";width:" +
                            pct(menu.w, m.W) +
                            ";height:" +
                            pct(menu.h, m.H),
                        onclick: function () {
                            expand(sel.key, true);
                        },
                    })
                );
            canvas.appendChild(sheet);
            if (st.thinking)
                note(
                    h("span.d-chip.dm-note" + (st.pop === "thinking" ? ".d-fade" : ""), {
                        role: "status",
                        html:
                            LSIcon("sparkles", 12) +
                            "<span>" +
                            esc(t("canvas.thinking", { topic: topicLabel(st.thinking) })) +
                            "</span>",
                    })
                );
            else if (st.kept)
                note(
                    h("button.d-chip.dm-note" + (st.pop === "kept" ? ".d-fade" : ""), {
                        type: "button",
                        title: t("canvas.undo"),
                        html:
                            LSIcon("undo-2", 12) +
                            "<span>" +
                            esc(
                                t("canvas.expanded", { count: st.added.length - st.before.length })
                            ) +
                            "</span>",
                        onclick: function () {
                            tl.cancel();
                            const back = st.before;
                            clearEdit();
                            st.added = back;
                            redraw();
                            paintTools();
                        },
                    })
                );
            if (m.dropped)
                note(h("span.d-chip.dm-more", { text: t("canvas.more", { count: m.dropped }) }));
            if (sel) {
                /* keep the selected box in view when the chart is taller than its box */
                const k = sheet.getBoundingClientRect().width / m.W;
                const top = sheet.offsetTop + sel.y * k - 12;
                const bottom = sheet.offsetTop + (sel.y + sel.h) * k + 12;
                if (top < canvas.scrollTop) canvas.scrollTop = Math.max(0, top);
                else if (bottom > canvas.scrollTop + canvas.clientHeight)
                    canvas.scrollTop = bottom - canvas.clientHeight;
            }
            ring();
        }
        function note(el: HTMLElement): void {
            notes.push(el);
            stage.appendChild(el);
        }
        /** A hint with its key cap: the sentence is formatted with a marker and split on it. */
        function keyHint(key: string, cap: string): HTMLElement {
            const parts = t(key, { key: "\u0001" }).split("\u0001");
            return h("span", null, [parts[0] ?? "", h("kbd.d-kbd", { text: cap }), parts[1] ?? ""]);
        }

        /** Expand with AI on a mind map topic: its subtopics arrive one by one, and one undo takes them back. */
        function expand(id: string, byUser: boolean): void {
            const adds = ADDS[id];
            if (!adds) {
                toast(t("canvas.expandOther"));
                return;
            }
            if (adds.every(a => st.added.includes(a))) {
                toast(t("canvas.expandDone"));
                return;
            }
            tl.cancel();
            st.before = st.added.slice();
            st.sel = id;
            st.kept = false;
            st.fresh = [];
            st.shown = null;
            if (byUser) st.published = false;
            if (opts.reduced) {
                st.added = st.added.concat(adds.filter(a => !st.added.includes(a)));
                st.fresh = adds.slice();
                st.kept = true;
                st.done = id;
                redraw();
                paintTools();
                return;
            }
            // While the model thinks, the app says so; then the subtopics land one by one.
            st.thinking = id;
            st.pop = "thinking";
            redraw();
            st.pop = null;
            paintTools();
            adds.forEach((a, k) => {
                tl.at(650 + k * 420, function () {
                    if (!st.added.includes(a)) st.added = st.added.concat(a);
                    st.fresh = st.fresh.concat(a);
                    st.thinking = k < adds.length - 1 ? id : null;
                    st.pop = a;
                    redraw();
                    st.pop = null;
                });
            });
            tl.at(650 + adds.length * 420, function () {
                st.kept = true;
                st.done = id;
                st.pop = "kept";
                redraw();
                st.pop = null;
            });
            tl.at(1050 + adds.length * 420, settle);
        }

        /** Once an entrance has played, drop its class: nothing is left mid-animation. */
        function settle(): void {
            root.querySelectorAll(".d-fade").forEach(el => {
                el.classList.remove("d-fade");
            });
        }
        /** Draw the diagram one box after another, then stop. */
        function generate(byUser: boolean): void {
            tl.cancel();
            const kind = TYPES[st.type] ?? "flowchart";
            let tip = "";
            if (byUser) {
                if (kind === "org_chart" || kind === "tree") tip = t("generate.otherKinds");
                else if (prompt.value.trim() && prompt.value.trim() !== t("generate.prompt"))
                    tip = t("generate.ownWords");
                if (kind === "mindmap") st.mode = "map";
                else if (kind !== "org_chart" && kind !== "tree") st.mode = "flow";
                clearEdit();
                if (st.mode === "map") st.added = [];
            }
            const total = model().boxes.length;
            if (!total || opts.reduced) {
                st.shown = null;
                redraw();
                paintTools();
                if (tip) toast(tip);
                return;
            }
            const every = Math.min(170, 1900 / total);
            st.sel = null;
            st.shown = 0;
            redraw();
            paintTools();
            for (let k = 1; k <= total; k++)
                tl.at(k * every, function () {
                    st.shown = k < total ? k : null;
                    st.pop = st.plan?.boxes[k - 1]?.key ?? null;
                    redraw();
                    st.pop = null;
                    if (k === total && tip) toast(tip);
                });
            tl.at(total * every + 400, settle);
        }

        /* A click elsewhere in the sample closes the export menu; so does Escape. */
        function onClick(e: Event): void {
            /* the Export button repaints itself, so ask the event's own path, not the (now detached) target */
            if (!st.menu || e.composedPath().includes(pub)) return;
            st.menu = false;
            paintTools();
        }
        function onKey(e: Event): void {
            if ((e as KeyboardEvent).key !== "Escape") return;
            if (st.menu) {
                st.menu = false;
                paintTools();
            } else if (st.sel != null && e.target !== ta) {
                st.sel = null;
                redraw();
            }
        }
        root.addEventListener("click", onClick);
        root.addEventListener("keydown", onKey);

        function setStep(i: number, o?: StepOptions): void {
            tl.cancel();
            const instant = !!o?.instant || opts.reduced;
            st.step = i;
            clearEdit();
            st.mode = i >= 2 ? "map" : "flow";
            st.type = i >= 2 ? MIND_MAP : FLOWCHART;
            st.theme = i >= 3 ? OCEAN : 0;
            st.added = i >= 3 ? (ADDS[EXPAND_AT] ?? []).slice() : [];
            prompt.value = t("generate.prompt");
            setText(example);
            paintTypes();
            applyTheme();
            if (i === 2) {
                st.sel = EXPAND_AT;
                if (instant) {
                    st.added = (ADDS[EXPAND_AT] ?? []).slice();
                    st.fresh = st.added.slice();
                    st.kept = true;
                    st.done = EXPAND_AT;
                } else {
                    // The topic is selected and its menu opens; then Expand with AI runs.
                    st.pop = "sel";
                    paintTools();
                    redraw();
                    st.pop = null;
                    tl.at(450, function () {
                        expand(EXPAND_AT, false);
                    });
                    return;
                }
            } else if (i === 3 && !instant) {
                st.theme = 0;
                applyTheme();
                tl.at(500, function () {
                    st.theme = OCEAN;
                    applyTheme();
                    paintTools();
                });
            } else if (i === 4) {
                if (instant) {
                    st.published = true;
                    st.menu = true;
                } else {
                    tl.at(500, function () {
                        st.published = true;
                        st.pop = "pub";
                        paintTools();
                        st.pop = null;
                    });
                    tl.at(950, function () {
                        st.menu = true;
                        st.pop = "menu";
                        paintTools();
                        st.pop = null;
                    });
                    tl.at(1350, settle);
                }
            }
            paintTools();
            if (i === 0 && !instant) generate(false);
            else redraw();
            st.pop = null;
        }

        ta.value = st.text;
        paintTypes();
        applyTheme();
        paintTools();
        redraw();
        return {
            setStep: setStep,
            destroy: function () {
                tl.cancel();
                root.removeEventListener("click", onClick);
                root.removeEventListener("keydown", onKey);
            },
        };
    },
};

export default sample;
