/*
 * Knowledge sample: add a source, watch the queue read it, browse the three
 * sections, open a PDF at its page, and keep connected sources current.
 * Steps match the Knowledge journey: 0 add · 1 queue · 2 browse · 3 viewer · 4 sync.
 *
 * Words come from src/messages/<locale>/samples/knowledge.json through opts.t.
 * File names, and folders named after an app or account, stay here; other
 * folder names, dates, document headings and sentences in documents are in
 * the catalogue.
 */
import { LSBrand, LSIcon } from "./icons";
import { D, R, type Sample, type StepOptions } from "./runtime";

const h = R.h;
const esc = R.esc;

D.css(
    "knowledge",
    [
        ".dk-main{flex:1;min-width:0;position:relative;display:flex;flex-direction:column}",
        ".dk-content{flex:1;min-width:0;display:flex;flex-direction:column}",
        ".dk-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--line)}",
        ".dk-ico{display:inline-flex;flex-shrink:0;color:var(--ink-3)}",
        /* queue */
        ".dk-queue{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px 16px;margin:8px 12px;padding:8px 12px;border:1px solid var(--line);background:var(--bg-2)}",
        ".dk-qcol{display:flex;flex-direction:column;gap:4px;min-width:0}",
        ".dk-qhead{display:flex;align-items:center;gap:6px;min-height:18px;min-width:0}",
        ".dk-qrow{display:grid;grid-template-columns:14px minmax(0,1fr) 48px 28px;align-items:center;gap:7px;min-height:20px;font-size:12px;color:var(--ink-2)}",
        ".dk-qrow .d-bar-track{height:5px}",
        ".dk-pct{font-family:var(--font-mono);font-size:10.5px;color:var(--ink-3);text-align:right}",
        ".dk-warn{background:var(--warn)}",
        ".dk-alert{display:inline-flex;justify-content:flex-end;color:var(--warn-ink)}",
        /* browse */
        ".dk-browse{flex:1;display:flex;min-width:0;border-top:1px solid var(--line)}",
        ".dk-tree{width:186px;flex-shrink:0;display:flex;flex-direction:column;gap:1px;padding:8px;border-right:1px solid var(--line);background:var(--bg-2)}",
        ".dk-sec{display:flex;align-items:center;gap:6px;width:100%;padding:4px 6px;border-radius:var(--r-sm);font-size:12px;font-weight:600;color:var(--ink-2)}",
        ".dk-sec:hover{background:var(--panel)}",
        ".dk-sec[aria-expanded=true]{color:var(--ink)}",
        ".dk-sec .d-badge{margin-left:auto}",
        ".dk-fold{display:flex;align-items:center;gap:6px;width:100%;padding:3px 6px;border-radius:var(--r-sm);font-size:12px;color:var(--ink-2)}",
        ".dk-fold:hover{background:var(--panel)}",
        ".dk-fold[aria-current=true]{background:var(--accent-soft);color:var(--accent-ink)}",
        ".dk-fold[aria-current=true] .dk-ico{color:inherit}",
        ".dk-right{flex:1;min-width:0;min-height:304px;position:relative;display:flex;flex-direction:column;padding:8px}",
        ".dk-list{flex:1;min-width:0;display:flex;flex-direction:column}",
        ".dk-filter{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;min-height:34px;padding:2px 6px 7px 2px}",
        ".dk-sel{padding:3px 4px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--panel);color:var(--ink);font-size:12px;max-width:100%}",
        ".dk-picked{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0;padding:2px 4px 2px 8px;border-radius:var(--r-sm);background:var(--accent-soft);color:var(--accent-ink);font-size:12px;font-weight:500}",
        ".dk-picked .d-btn{padding:3px 8px}",
        ".dk-row{display:flex;align-items:center;gap:2px;min-width:0;border-top:1px solid var(--line-2)}",
        ".dk-row .d-check{margin:0 4px 0 6px}",
        ".dk-file{flex:1;min-width:0;display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:var(--r-sm);font-size:12.5px}",
        ".dk-file:hover{background:var(--panel-2)}",
        ".dk-name{flex:1;font-weight:500;color:var(--ink)}",
        ".dk-kind,.dk-where,.dk-when{flex-shrink:0;font-size:11.5px;color:var(--ink-3)}",
        ".dk-kind{width:62px}",
        ".dk-where{width:140px}",
        ".dk-when{width:68px;text-align:right}",
        ".dk-more{position:relative;display:inline-flex;flex-shrink:0}",
        ".dk-dots{display:inline-flex;padding:4px;border-radius:var(--r-xs);color:var(--ink-3)}",
        ".dk-dots:hover,.dk-dots[aria-expanded=true]{background:var(--panel-2);color:var(--ink)}",
        ".dk-menu{position:absolute;right:0;top:calc(100% + 2px);z-index:4;min-width:156px;padding:4px;background:var(--panel);border:1px solid var(--line);border-radius:var(--r-md);box-shadow:var(--shadow-3)}",
        ".dk-menu button{display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;border-radius:var(--r-sm);font-size:12px;white-space:nowrap}",
        ".dk-menu button:hover{background:var(--panel-2)}",
        ".dk-menu .dk-key{background:var(--accent-soft);color:var(--accent-ink)}",
        ".dk-menu .dk-key .dk-ico{color:inherit}",
        /* viewer */
        ".dk-vwrap{position:absolute;inset:8px;display:flex}",
        ".dk-viewer{flex:1;min-width:0;display:flex;flex-direction:column;border:1px solid var(--line);background:var(--bg-2);overflow:hidden}",
        ".dk-vbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:5px 8px;border-bottom:1px solid var(--line);background:var(--panel)}",
        ".dk-vbar .d-btn{padding:3px 8px}",
        ".dk-vbar .d-btn[aria-pressed=true]{background:var(--accent-soft);color:var(--accent-ink);border-color:transparent}",
        ".dk-find{position:relative;width:170px;max-width:100%}",
        ".dk-find>svg{position:absolute;left:7px;top:6px;color:var(--ink-4);pointer-events:none}",
        ".dk-find .d-input{padding:3px 8px 3px 26px;font-size:12px}",
        ".dk-pager{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--ink-2);white-space:nowrap}",
        ".dk-pager button{display:inline-flex;padding:3px;border-radius:var(--r-xs);color:var(--ink-3)}",
        ".dk-pager button:hover{background:var(--panel-2);color:var(--ink)}",
        ".dk-pagebox{min-width:24px;padding:1px 5px;border:1px solid var(--line);border-radius:var(--r-xs);background:var(--panel);text-align:center;font-variant-numeric:tabular-nums;color:var(--ink)}",
        ".dk-hls{display:inline-flex;align-items:center;gap:5px;padding:0 2px}",
        ".dk-c0{--c:var(--warn)}",
        ".dk-c1{--c:var(--ok)}",
        ".dk-c2{--c:var(--info)}",
        ".dk-c3{--c:var(--hue-magenta)}",
        ".dk-sw{width:13px;height:13px;border-radius:50%;background:var(--c)}",
        ".dk-sw[aria-pressed=true]{box-shadow:0 0 0 2px var(--panel),0 0 0 3.5px var(--ink-3)}",
        ".dk-vbody{flex:1;display:flex;min-width:0;min-height:0}",
        ".dk-strip{width:152px;flex-shrink:0;display:flex;flex-direction:column;gap:1px;padding:8px;border-right:1px solid var(--line);overflow:hidden}",
        ".dk-strip .d-label{padding:0 6px 4px}",
        ".dk-strip .d-seg{margin:0 0 6px;align-self:flex-start}",
        ".dk-strip .d-seg button{padding:2px 7px;font-size:11px}",
        ".dk-toc{display:flex;gap:6px;width:100%;padding:3px 6px;border-radius:var(--r-sm);font-size:11.5px;color:var(--ink-2)}",
        ".dk-toc:hover{background:var(--panel)}",
        ".dk-toc[aria-current=true]{background:var(--accent-soft);color:var(--accent-ink)}",
        ".dk-toc>:last-child{margin-left:auto;font-family:var(--font-mono);font-size:10.5px;opacity:.7}",
        ".dk-thumbs{display:grid;grid-template-columns:repeat(4,1fr);gap:5px;padding:0 4px}",
        ".dk-thumb{aspect-ratio:3/4;display:flex;align-items:flex-end;justify-content:center;padding-bottom:1px;border:1px solid var(--line);border-radius:var(--r-xs);background:var(--panel);font-size:9.5px;color:var(--ink-3)}",
        ".dk-thumb:hover{border-color:var(--ink-4)}",
        ".dk-thumb[aria-current=true]{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent);color:var(--accent-ink)}",
        ".dk-stage{flex:1;min-width:0;display:flex;justify-content:center;padding:10px 14px 0;background:var(--bg-sunk);overflow:hidden}",
        ".dk-page{width:100%;max-width:450px;display:flex;flex-direction:column;gap:7px;padding:13px 18px;background:var(--panel);border:1px solid var(--line);border-bottom:0;border-radius:var(--r-xs) var(--r-xs) 0 0;box-shadow:var(--shadow-2);font-size:11.5px;line-height:1.5;color:var(--ink-2)}",
        ".dk-page b{font-size:13px;font-weight:600;color:var(--ink)}",
        ".dk-page .d-skel{background:var(--line)}",
        ".dk-hl{padding:0 2px;border-radius:2px;color:inherit;background:color-mix(in oklab,var(--c) 34%,transparent)}",
        ".dk-found{border-radius:2px;background:var(--accent-soft);color:var(--accent-ink);box-shadow:0 0 0 1px var(--accent)}",
        /* connections */
        ".dk-conn{display:flex;flex-wrap:wrap;align-items:center;gap:5px 16px;margin:8px 12px;padding:7px 12px;border:1px solid var(--line);background:var(--bg-2);font-size:12px}",
        ".dk-connitem{display:inline-flex;align-items:center;gap:6px;min-width:0}",
        ".dk-connitem b{font-weight:600;white-space:nowrap}",
        /* add a source */
        ".dk-scrim{position:absolute;inset:0;z-index:6;display:flex;align-items:flex-start;justify-content:center;padding:14px;background:var(--scrim)}",
        /* `hidden` must win over the display these boxes set, whatever base styles the page has. */
        ".dk-scrim[hidden],.dk-strip[hidden]{display:none}",
        ".dk-add{width:100%;max-width:680px;max-height:100%;display:flex;flex-direction:column;background:var(--panel);border:1px solid var(--line);box-shadow:var(--shadow-3)}",
        ".dk-addhead{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--line)}",
        ".dk-x{display:inline-flex;padding:3px;border-radius:var(--r-xs);color:var(--ink-3)}",
        ".dk-x:hover{background:var(--panel-2);color:var(--ink)}",
        ".dk-addbody{display:grid;grid-template-columns:.85fr 1.1fr 1.1fr;gap:8px 12px;padding:10px 10px 12px;overflow:auto}",
        ".dk-addcol{display:flex;flex-direction:column;gap:1px;min-width:0}",
        ".dk-addcol .d-label{padding:2px 6px 4px}",
        ".dk-additem{display:flex;align-items:flex-start;gap:9px;width:100%;min-width:0;padding:4px 6px;border-radius:var(--r-sm);font-size:12.5px;line-height:1.3}",
        ".dk-additem:hover{background:var(--panel-2)}",
        ".dk-additem>.dk-ico{margin-top:1px}",
        ".dk-addtxt{flex:1;min-width:0;display:flex;flex-direction:column}",
        ".dk-addtxt b{font-weight:500}",
        ".dk-addtxt .d-muted{font-size:11px}",
        "@container demo (max-width:700px){.dk-where{display:none}.dk-qrow{grid-template-columns:14px minmax(0,1fr) 36px 14px}.dk-qrow .dk-pct{display:none}}",
        "@container demo (max-width:560px){.dk-queue{grid-template-columns:minmax(0,1fr)}.dk-qrow{grid-template-columns:14px minmax(0,1fr) 48px 28px}.dk-qrow .dk-pct{display:block}.dk-browse{flex-direction:column}.dk-tree{width:auto;flex-direction:row;flex-wrap:wrap;gap:4px;border-right:0;border-bottom:1px solid var(--line)}.dk-fold{display:none}.dk-sec{width:auto;padding:4px 9px}.dk-sec[aria-expanded=true]{background:var(--panel);box-shadow:inset 0 0 0 1px var(--line)}.dk-sec .d-badge{margin-left:2px}.dk-sec>.dk-ico:first-child{display:none}.dk-when,.dk-kind{display:none}.dk-vbody{flex-direction:column}.dk-strip{width:auto;flex-direction:row;flex-wrap:wrap;gap:2px 4px;border-right:0;border-bottom:1px solid var(--line)}.dk-strip .d-label,.dk-strip .d-seg{width:100%}.dk-strip .d-seg{width:auto}.dk-toc{width:auto}.dk-toc>:last-child{margin-left:2px}.dk-thumbs{width:100%;grid-template-columns:repeat(8,1fr)}.dk-addbody{grid-template-columns:minmax(0,1fr)}.dk-addtxt{flex-direction:row;align-items:baseline;gap:8px}.dk-addtxt b{white-space:nowrap}.dk-addtxt .d-muted{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dk-vwrap{position:static;flex:1}}",
    ].join("")
);

/** The source types the app names (sources.sourceTypes); a file's Type column. */
type TypeId = "doc" | "audio" | "video" | "web" | "youtube" | "mindmap" | "gmail" | "notion";
const TYPES: TypeId[] = ["doc", "audio", "video", "web", "youtube", "mindmap", "gmail", "notion"];
type KindId =
    | "pdf"
    | "docx"
    | "xlsx"
    | "pptx"
    | "md"
    | "mail"
    | "notion"
    | "mp3"
    | "mp4"
    | "url"
    | "youtube"
    | "mindmap";
interface Glyph {
    icon?: string;
    brand?: string;
}
interface Kind extends Glyph {
    type: TypeId;
}
const KINDS: Record<KindId, Kind> = {
    pdf: { icon: "file-text", type: "doc" },
    docx: { icon: "file-text", type: "doc" },
    xlsx: { icon: "file-spreadsheet", type: "doc" },
    pptx: { icon: "presentation", type: "doc" },
    md: { icon: "file-text", type: "doc" },
    mail: { brand: "gmail", type: "gmail" },
    notion: { brand: "notion", type: "notion" },
    mp3: { icon: "file-audio", type: "audio" },
    mp4: { icon: "file-video", type: "video" },
    url: { icon: "globe", type: "web" },
    youtube: { brand: "youtube", type: "youtube" },
    mindmap: { icon: "network", type: "mindmap" },
};
/** Kinds that are uploaded documents: what an Extract table's rows can be. */
const DOCUMENTS: KindId[] = ["pdf", "docx", "xlsx", "pptx", "md"];

type SectionId = "workspace" | "shared" | "private";
interface Section {
    id: SectionId;
    icon: string;
    folders: string[];
}
const SECTIONS: Section[] = [
    {
        id: "workspace",
        icon: "building-2",
        folders: ["Customers", "Customers/Interviews", "Product", "Product/Launch plan", "Finance"],
    },
    { id: "shared", icon: "users", folders: ["Board updates", "Design partners"] },
    {
        id: "private",
        icon: "lock",
        folders: ["Gmail", "Gmail/dana@example.com", "Notion", "Notion/Acme", "Drafts"],
    },
];
/** Folders whose names are words, by their key in the catalogue (folders.<key>). Paths above stay the ids. */
const FOLDER_KEYS: Record<string, string> = {
    Customers: "customers",
    Interviews: "interviews",
    Product: "product",
    "Launch plan": "launchPlan",
    Finance: "finance",
    "Board updates": "boardUpdates",
    "Design partners": "designPartners",
    Drafts: "drafts",
};

/** A PDF's pages and outline; headings and sentences are catalogue entries under docs.<id>. */
interface Doc {
    id: "report" | "board";
    pages: number;
    page: number;
    toc: [string, number][];
    /** Pages whose text is written out: the page number and its catalogue entries. */
    text: Partial<Record<number, [string, string, string]>>;
}
const REPORT: Doc = {
    id: "report",
    pages: 12,
    page: 4,
    toc: [
        ["toc1", 1],
        ["toc2", 2],
        ["toc3", 3],
        ["toc4", 4],
        ["toc5", 9],
    ],
    text: { 4: ["p4a", "p4b", "p4c"] },
};
const BOARD: Doc = {
    id: "board",
    pages: 6,
    page: 1,
    toc: [
        ["toc1", 1],
        ["toc2", 2],
        ["toc3", 5],
    ],
    text: {},
};

/** `when` is a catalogue entry under when.<key>. */
interface SourceFile {
    sec: number;
    n: string;
    k: KindId;
    f: string;
    when: string;
    doc?: Doc;
}
const FILES: SourceFile[] = [
    {
        sec: 0,
        n: "Customer research report.pdf",
        k: "pdf",
        f: "Customers",
        when: "days2",
        doc: REPORT,
    },
    {
        sec: 0,
        n: "Interview 5, operations lead.docx",
        k: "docx",
        f: "Customers/Interviews",
        when: "days3",
    },
    { sec: 0, n: "Onboarding funnel.xlsx", k: "xlsx", f: "Product", when: "yesterday" },
    { sec: 0, n: "Board deck Q3.pptx", k: "pptx", f: "Finance", when: "lastWeek" },
    { sec: 0, n: "Customer call 14 Nov.mp3", k: "mp3", f: "Customers/Interviews", when: "today" },
    { sec: 0, n: "Launch walkthrough.mp4", k: "mp4", f: "Product/Launch plan", when: "today" },
    { sec: 0, n: "acme.example.com/pricing", k: "url", f: "Product", when: "days4" },
    { sec: 0, n: "Product walkthrough", k: "youtube", f: "Product", when: "lastWeek" },
    { sec: 0, n: "Order fulfilment", k: "mindmap", f: "Product", when: "today" },
    {
        sec: 1,
        n: "Board update, October.pdf",
        k: "pdf",
        f: "Board updates",
        when: "weeks3",
        doc: BOARD,
    },
    { sec: 1, n: "Design partner notes.docx", k: "docx", f: "Design partners", when: "lastWeek" },
    { sec: 1, n: "Pilot kickoff call.mp4", k: "mp4", f: "Design partners", when: "lastWeek" },
    { sec: 2, n: "Re: renewal terms", k: "mail", f: "Gmail/dana@example.com", when: "today" },
    { sec: 2, n: "Weekly notes", k: "notion", f: "Notion/Acme", when: "yesterday" },
    { sec: 2, n: "Draft pricing page.md", k: "md", f: "Drafts", when: "monday" },
];

interface QueueRow {
    n: string;
    k: KindId;
    warn?: boolean;
    pct?: number;
}
const QUEUE: { g: "running" | "waiting" | "attention"; rows: QueueRow[] }[] = [
    {
        g: "running",
        rows: [
            { n: "Customer call 14 Nov.mp3", k: "mp3" },
            { n: "Launch walkthrough.mp4", k: "mp4" },
        ],
    },
    {
        g: "waiting",
        rows: [
            { n: "Board deck Q3.pptx", k: "pptx" },
            { n: "acme.example.com/pricing", k: "url" },
        ],
    },
    { g: "attention", rows: [{ n: "scan_0412.pdf", k: "pdf", warn: true }] },
];

/** Add a source, as the app groups it (sources.addSourceModal). No GitHub, no Dropbox. */
type AddNote = "open" | "connect" | "obsidian" | "sessions";
interface AddItem extends Glyph {
    id: string;
    go?: string;
    note: AddNote;
}
const ADD: { g: "create" | "upload" | "connect"; items: AddItem[] }[] = [
    {
        g: "create",
        items: [
            { id: "mindmap", icon: "network", go: "mindmap", note: "open" },
            { id: "file", icon: "file-pen-line", note: "open" },
            { id: "paste", icon: "clipboard", note: "open" },
        ],
    },
    {
        g: "upload",
        items: [
            { id: "files", icon: "upload", note: "open" },
            { id: "folder", icon: "folder", note: "open" },
            { id: "audio", icon: "audio-lines", note: "open" },
            { id: "video", icon: "video", note: "open" },
            { id: "url", icon: "link", note: "open" },
            { id: "youtube", brand: "youtube", note: "open" },
            { id: "artifact", icon: "code-xml", note: "open" },
        ],
    },
    {
        g: "connect",
        items: [
            { id: "microsoft365", brand: "onedrive", note: "connect" },
            { id: "gmail", brand: "gmail", note: "connect" },
            { id: "outlook", brand: "outlook", note: "connect" },
            { id: "notion", brand: "notion", note: "connect" },
            { id: "obsidian", brand: "obsidian", note: "obsidian" },
            { id: "slack", brand: "slack", note: "connect" },
            { id: "sessions", icon: "terminal", note: "sessions" },
        ],
    },
];
/** Connected sources: the brand mark, the catalogue entry naming it, and how many minutes ago it synced. */
const CONNECTIONS: [string, string, number][] = [
    ["drive", "conn.drive", 4],
    ["notion", "add.items.notion.label", 9],
    ["gmail", "add.items.gmail.label", 12],
];
const HIGHLIGHTS = ["yellow", "green", "blue", "pink"];
const PARTS = ["add", "queue", "browse", "viewer", "sync"];
const RUN_REST = [64, 38];

function ico(o: Glyph, size = 14): HTMLElement {
    return h("span.dk-ico", {
        html: o.brand ? LSBrand(o.brand, size) : LSIcon(o.icon ?? "", size),
    });
}

const sample: Sample = {
    steps: 5,
    mount(root, opts) {
        const t = opts.t;
        const tl = D.timeline();
        const st: {
            step: number;
            add: boolean;
            sec: number;
            folder: string | null;
            type: TypeId | "all";
            view: SourceFile | null;
            page: number;
            strip: boolean;
            stripTab: "outline" | "thumbs";
            find: string;
            hl: number;
            menu: number | null;
            picked: SourceFile[];
            run: number[];
            extra: QueueRow | null;
        } = {
            step: 2,
            add: false,
            sec: 0,
            folder: null,
            type: "all",
            view: null,
            page: 1,
            strip: false,
            stripTab: "outline",
            find: "",
            hl: 0,
            menu: null,
            picked: [],
            run: RUN_REST.slice(),
            extra: null,
        };
        const frame = D.frame(root, { icon: "folder", title: t("app.title") });

        const addBtn = h("button.d-btn.d-btn--primary", {
            type: "button",
            "aria-haspopup": "dialog",
            html: LSIcon("plus", 13) + "<span>" + esc(t("app.addKnowledge")) + "</span>",
            onclick: () => openAdd(true),
        });
        const queueEl = h("div.dk-queue", {
            "data-part": "queue",
            role: "group",
            "aria-label": t("queue.title"),
            "aria-live": "polite",
        });
        const tree = h("div.dk-tree");
        const right = h("div.dk-right");
        const content = h("div.dk-content", null, [
            h("div.dk-head", null, [
                h("span.d-h", { text: t("app.heading") }),
                h("span.d-grow"),
                addBtn,
            ]),
            queueEl,
            h("div.dk-browse", null, [tree, right]),
            h("div.dk-conn", { "data-part": "sync" }, [
                h("span.d-label", { text: t("conn.title") }),
                ...CONNECTIONS.map(([brand, name, minutes]) =>
                    h("span.dk-connitem", null, [
                        ico({ brand }),
                        h("b", { text: t(name) }),
                        h("span.d-dot.d-dot--ok"),
                        h("span.d-muted", { text: t("conn.synced", { count: minutes }) }),
                    ])
                ),
                h("span.d-muted.d-small", { text: t("conn.note") }),
            ]),
        ]);
        const scrim = h("div.dk-scrim", { hidden: true });
        scrim.addEventListener("click", e => {
            if (e.target === scrim) closeAdd(true);
        });
        frame.body.appendChild(h("div.dk-main", null, [content, scrim]));

        function ring(): void {
            D.focus(root, PARTS[st.step]);
        }
        function wide(): boolean {
            return root.getBoundingClientRect().width > 560;
        }
        function typeLabel(k: KindId): string {
            return t("types." + KINDS[k].type);
        }
        /** A folder's name in the page's language; app and account folders (Gmail, Notion, an address) keep theirs. */
        function folderName(segment: string): string {
            const key = FOLDER_KEYS[segment];
            return key ? t("folders." + key) : segment;
        }
        function where(path: string): string {
            return path.split("/").map(folderName).join(" › ");
        }

        /* ── Queue: bars are kept as elements so a width change can animate ── */
        let runBars: { fill: HTMLElement; label: HTMLElement }[] = [];
        function paintQueue(): void {
            queueEl.textContent = "";
            runBars = [];
            QUEUE.forEach((col, ci) => {
                const rows = ci === 0 && st.extra ? col.rows.concat([st.extra]) : col.rows;
                const el = h("div.dk-qcol", null, [
                    h("div.dk-qhead", null, [
                        h("span.d-label.d-trunc", { text: t("queue." + col.g) }),
                        h(
                            "span.d-badge" +
                                (ci === 2 ? ".d-badge--warn" : ci === 0 ? ".d-badge--accent" : ""),
                            { text: String(rows.length) }
                        ),
                    ]),
                ]);
                rows.forEach((r, ri) => {
                    const pct =
                        ci === 0
                            ? r === st.extra
                                ? (st.extra.pct ?? 0)
                                : (st.run[ri] ?? 0)
                            : r.warn
                              ? 45
                              : 0;
                    const fill = h("div.d-bar-fill" + (r.warn ? ".dk-warn" : ""), {
                        style: "width:" + String(pct) + "%",
                    });
                    const label = r.warn
                        ? h("span.dk-alert", {
                              role: "img",
                              "aria-label": t("queue.stopped"),
                              title: t("queue.stopped"),
                              html: LSIcon("triangle-alert", 12),
                          })
                        : h("span.dk-pct", { text: ci === 0 ? String(pct) + "%" : "" });
                    if (ci === 0) runBars.push({ fill, label });
                    el.appendChild(
                        h("div.dk-qrow", null, [
                            ico(KINDS[r.k], 13),
                            h("span.d-trunc", { text: r.n, title: r.n }),
                            h("div.d-bar-track", null, [fill]),
                            label,
                        ])
                    );
                });
                queueEl.appendChild(el);
            });
        }
        function setBar(
            bar: { fill: HTMLElement; label: HTMLElement } | undefined,
            v: number
        ): void {
            if (!bar) return;
            bar.fill.style.width = String(v) + "%";
            bar.label.textContent = String(v) + "%";
        }
        function setRun(vals: number[]): void {
            st.run = vals;
            vals.forEach((v, i) => setBar(runBars[i], v));
        }
        /** Re-embed: the file is read again, shown once in Running now, then leaves the queue. */
        function reembed(f: SourceFile): void {
            tl.cancel();
            st.menu = null;
            st.run = RUN_REST.slice();
            const extra: QueueRow = { n: f.n, k: f.k, pct: 0 };
            st.extra = extra;
            paintQueue();
            paintRight();
            const mine = runBars[runBars.length - 1];
            [
                [80, 46],
                [750, 100],
            ].forEach(([ms, pct]) => {
                tl.at(ms ?? 0, () => {
                    extra.pct = pct;
                    setBar(mine, pct ?? 0);
                });
            });
            tl.at(1700, () => {
                st.extra = null;
                paintQueue();
                ring();
            });
            ring();
        }

        /* ── Sections and folders ── */
        function paintTree(): void {
            tree.textContent = "";
            SECTIONS.forEach((s, i) => {
                const on = st.sec === i;
                tree.appendChild(
                    h(
                        "button.dk-sec",
                        {
                            type: "button",
                            "aria-expanded": on ? "true" : "false",
                            onclick: () => {
                                st.sec = i;
                                st.folder = null;
                                st.view = null;
                                st.menu = null;
                                st.picked = [];
                                paintTree();
                                paintRight();
                            },
                        },
                        [
                            ico({ icon: on ? "chevron-down" : "chevron-right" }, 12),
                            ico(s, 13),
                            h("span", { text: t("sections." + s.id) }),
                            h("span.d-badge", {
                                text: String(FILES.filter(f => f.sec === i).length),
                            }),
                        ]
                    )
                );
                if (!on) return;
                s.folders.forEach(path => {
                    const depth = path.split("/").length - 1;
                    tree.appendChild(
                        h(
                            "button.dk-fold",
                            {
                                type: "button",
                                style: "padding-left:" + String(24 + depth * 14) + "px",
                                "aria-current": st.folder === path ? "true" : null,
                                onclick: () => {
                                    st.folder = st.folder === path ? null : path;
                                    st.view = null;
                                    st.menu = null;
                                    paintTree();
                                    paintRight();
                                },
                            },
                            [
                                ico({ icon: st.folder === path ? "folder-open" : "folder" }, 13),
                                h("span.d-trunc", {
                                    text: folderName(path.split("/").pop() ?? path),
                                }),
                            ]
                        )
                    );
                });
            });
        }

        /* ── File list ── */
        function visible(): SourceFile[] {
            const folder = st.folder;
            return FILES.filter(
                f =>
                    f.sec === st.sec &&
                    (!folder || f.f === folder || f.f.startsWith(folder + "/")) &&
                    (st.type === "all" || KINDS[f.k].type === st.type)
            );
        }
        function openFile(f: SourceFile): void {
            tl.cancel();
            st.view = f;
            st.menu = null;
            st.page = f.doc ? f.doc.page : 1;
            st.strip = f.k === "pdf" && wide();
            st.stripTab = "outline";
            st.find = "";
            st.hl = 0;
            paintRight();
        }
        function menuItem(
            icon: string,
            label: string,
            onclick: () => void,
            key?: boolean
        ): HTMLElement {
            return h("button" + (key ? ".dk-key" : ""), {
                type: "button",
                role: "menuitem",
                html: LSIcon(icon, 13, "dk-ico") + "<span>" + esc(label) + "</span>",
                onclick,
            });
        }
        function paintList(): void {
            const files = visible();
            const rows = h("div.dk-rows");
            files.forEach((f, i) => {
                const open = st.menu === i;
                const picked = st.picked.includes(f);
                rows.appendChild(
                    h("div.dk-row", null, [
                        h("input.d-check", {
                            type: "checkbox",
                            checked: picked,
                            "aria-label": picked
                                ? t("list.deselect", { name: f.n })
                                : t("list.select", { name: f.n }),
                            onchange: () => {
                                st.picked = picked
                                    ? st.picked.filter(x => x !== f)
                                    : st.picked.concat([f]);
                                st.menu = null;
                                paintRight();
                            },
                        }),
                        h("button.dk-file", { type: "button", onclick: () => openFile(f) }, [
                            ico(KINDS[f.k], 15),
                            h("span.dk-name.d-trunc", { text: f.n }),
                            h("span.dk-kind.d-trunc", { text: typeLabel(f.k) }),
                            h("span.dk-where.d-trunc", { text: where(f.f) }),
                            h("span.dk-when.d-trunc", { text: t("when." + f.when) }),
                        ]),
                        h("span.dk-more", null, [
                            h("button.dk-dots", {
                                type: "button",
                                "aria-label": t("list.actionsFor", { title: f.n }),
                                "aria-expanded": open ? "true" : "false",
                                html: LSIcon("ellipsis", 15),
                                onclick: () => {
                                    st.menu = open ? null : i;
                                    paintRight();
                                },
                            }),
                            open
                                ? h("div.dk-menu", { role: "menu" }, [
                                      menuItem("eye", t("menu.open"), () => openFile(f)),
                                      menuItem(
                                          "refresh-cw",
                                          t("menu.reembed"),
                                          () => reembed(f),
                                          true
                                      ),
                                      menuItem("share-2", t("menu.share"), () => {
                                          st.menu = null;
                                          paintRight();
                                          R.toast(t("menu.shareNote"));
                                      }),
                                  ])
                                : null,
                        ]),
                    ])
                );
            });
            if (!files.length) rows.appendChild(h("div.d-empty", { text: t("list.empty") }));

            let bar: HTMLElement;
            if (st.picked.length) {
                const docs = st.picked.filter(f => DOCUMENTS.includes(f.k));
                bar = h("div.dk-picked", { "aria-live": "polite" }, [
                    h("span", { text: t("list.selected", { count: st.picked.length }) }),
                    h("button.d-btn", {
                        type: "button",
                        html: LSIcon("zap", 12) + "<span>" + esc(t("list.ask")) + "</span>",
                        onclick: () => (opts.go ? opts.go("chat") : R.toast(t("list.askNote"))),
                    }),
                    docs.length
                        ? h("button.d-btn", {
                              type: "button",
                              html:
                                  LSIcon("table-2", 12) +
                                  "<span>" +
                                  esc(t("list.extract")) +
                                  "</span>",
                              onclick: () =>
                                  opts.go
                                      ? opts.go("extract")
                                      : R.toast(t("list.extractNote", { count: docs.length })),
                          })
                        : null,
                    h("button.dk-x", {
                        type: "button",
                        "aria-label": t("list.clear"),
                        html: LSIcon("x", 13),
                        onclick: () => {
                            st.picked = [];
                            paintRight();
                        },
                    }),
                ]);
            } else {
                const select = h(
                    "select.dk-sel",
                    { "aria-label": t("list.type") },
                    [
                        h("option", {
                            value: "all",
                            selected: st.type === "all",
                            text: t("list.allTypes"),
                        }),
                    ].concat(
                        TYPES.map(id =>
                            h("option", {
                                value: id,
                                selected: st.type === id,
                                text: t("types." + id),
                            })
                        )
                    )
                ) as HTMLSelectElement;
                select.addEventListener("change", () => {
                    st.type = TYPES.find(id => id === select.value) ?? "all";
                    st.menu = null;
                    paintRight();
                });
                bar = select;
            }
            const section = SECTIONS[st.sec];
            const place = st.folder ? where(st.folder) : section ? t("sections." + section.id) : "";
            right.appendChild(
                h("div.dk-list", { "data-part": "browse" }, [
                    h("div.dk-filter", null, [
                        bar,
                        h("span.d-grow"),
                        h("span.d-muted.d-small", {
                            "aria-live": "polite",
                            text: t("list.count", { where: place, count: files.length }),
                        }),
                    ]),
                    rows,
                ])
            );
        }

        /* ── Viewer ── */
        let pageHost: HTMLElement | null = null;
        let stripHost: HTMLElement | null = null;
        let findNote: HTMLElement | null = null;
        let pageBox: HTMLElement | null = null;
        /** Text with the visitor's search term marked. Built from text nodes only. */
        function marked(text: string, count: { n: number }): Node[] {
            const q = st.find.trim().toLowerCase();
            const out: Node[] = [];
            const low = text.toLowerCase();
            let i = 0;
            if (q)
                for (let at = low.indexOf(q, i); at !== -1; at = low.indexOf(q, i)) {
                    if (at > i) out.push(document.createTextNode(text.slice(i, at)));
                    out.push(h("mark.dk-found", { text: text.slice(at, at + q.length) }));
                    i = at + q.length;
                    count.n++;
                }
            out.push(document.createTextNode(text.slice(i)));
            return out;
        }
        function skel(w: number): HTMLElement {
            return h("div.d-skel", { style: "width:" + String(w) + "%" });
        }
        function docWord(doc: Doc, key: string): string {
            return t("docs." + doc.id + "." + key);
        }
        function paintPage(): void {
            const f = st.view;
            if (!f || !pageHost) return;
            const doc = f.doc;
            const count = { n: 0 };
            let heading = f.n;
            if (doc)
                doc.toc.forEach(([key, p]) => {
                    if (p <= st.page) heading = docWord(doc, key);
                });
            const page = h("div.dk-page", null, [h("b", null, marked(heading, count))]);
            const lines = doc?.text[st.page];
            if (!doc) page.appendChild(h("span.d-muted", { text: t("notes." + KINDS[f.k].type) }));
            if (doc && lines) {
                page.appendChild(h("p", null, marked(docWord(doc, lines[0]), count)));
                page.appendChild(skel(92));
                page.appendChild(skel(64));
                page.appendChild(
                    h("p", null, [
                        h(
                            "mark.dk-hl.dk-c" + String(st.hl),
                            null,
                            marked(docWord(doc, lines[1]), count)
                        ),
                    ])
                );
                page.appendChild(h("p", null, marked(docWord(doc, lines[2]), count)));
                [88, 95, 52].forEach(w => page.appendChild(skel(w)));
            } else
                [94, 88, 97, 61, 0, 90, 96, 84, 42, 0, 93, 70].forEach((w, n) => {
                    page.appendChild(
                        w ? skel(Math.max(30, w - ((st.page * 7 + n * 3) % 9))) : h("span")
                    );
                });
            pageHost.textContent = "";
            pageHost.appendChild(page);
            if (pageBox) pageBox.textContent = String(st.page);
            if (findNote)
                findNote.textContent = st.find.trim()
                    ? count.n
                        ? t("viewer.findCount", { current: 1, total: count.n })
                        : t("viewer.findNone")
                    : "";
            if (!stripHost || !doc) return;
            stripHost.textContent = "";
            stripHost.hidden = !st.strip;
            if (!st.strip) return;
            stripHost.appendChild(h("span.d-label", { text: t("viewer.contents") }));
            stripHost.appendChild(
                h(
                    "div.d-seg",
                    { role: "group", "aria-label": t("viewer.contents") },
                    (["outline", "thumbs"] as const).map(tab =>
                        h("button", {
                            type: "button",
                            "aria-pressed": st.stripTab === tab ? "true" : "false",
                            text: t("viewer." + tab),
                            onclick: () => {
                                st.stripTab = tab;
                                paintPage();
                            },
                        })
                    )
                )
            );
            if (st.stripTab === "outline") {
                doc.toc.forEach(([key, p], n) => {
                    const next = doc.toc[n + 1];
                    stripHost?.appendChild(
                        h(
                            "button.dk-toc",
                            {
                                type: "button",
                                "aria-current":
                                    st.page >= p && (!next || st.page < next[1]) ? "true" : null,
                                onclick: () => {
                                    st.page = p;
                                    paintPage();
                                },
                            },
                            [
                                h("span.d-trunc", { text: docWord(doc, key) }),
                                h("span", { text: String(p) }),
                            ]
                        )
                    );
                });
            } else {
                const grid = h("div.dk-thumbs");
                for (let p = 1; p <= doc.pages; p++) {
                    const n = p;
                    grid.appendChild(
                        h("button.dk-thumb", {
                            type: "button",
                            "aria-label": t("viewer.pageTitle", { label: n }),
                            "aria-current": st.page === n ? "true" : null,
                            text: String(n),
                            onclick: () => {
                                st.page = n;
                                paintPage();
                            },
                        })
                    );
                }
                stripHost.appendChild(grid);
            }
        }
        function paintViewer(f: SourceFile): void {
            const doc = f.doc;
            const section = SECTIONS[f.sec];
            const viewer = h("div.dk-viewer", {
                "data-part": "viewer",
                role: "group",
                "aria-label": f.n,
            });
            viewer.appendChild(
                h("div.dk-vbar", null, [
                    h("button.d-btn.d-btn--ghost", {
                        type: "button",
                        html:
                            LSIcon("chevron-left", 13) +
                            "<span>" +
                            esc(section ? t("sections." + section.id) : "") +
                            "</span>",
                        onclick: closeViewer,
                    }),
                    ico(KINDS[f.k], 14),
                    h("span.d-h.d-trunc.d-grow", { text: f.n }),
                    h("button.dk-x", {
                        type: "button",
                        "aria-label": t("viewer.close", { name: f.n }),
                        html: LSIcon("x", 14),
                        onclick: closeViewer,
                    }),
                ])
            );
            pageHost = h("div.dk-stage");
            stripHost = null;
            findNote = null;
            pageBox = null;
            if (doc) {
                const find = h("input.d-input", {
                    type: "text",
                    autocomplete: "off",
                    placeholder: t("viewer.find"),
                    "aria-label": t("viewer.find"),
                }) as HTMLInputElement;
                find.addEventListener("input", () => {
                    st.find = find.value;
                    paintPage();
                });
                const findWrap = h("div.dk-find", { html: LSIcon("search", 12) });
                findWrap.appendChild(find);
                findNote = h("span.d-muted.d-small", { "aria-live": "polite" });
                pageBox = h("span.dk-pagebox", { "aria-label": t("viewer.pageNumber") });
                const contents = h("button.d-btn", {
                    type: "button",
                    "aria-pressed": st.strip ? "true" : "false",
                    html: LSIcon("list", 12) + "<span>" + esc(t("viewer.contents")) + "</span>",
                });
                contents.addEventListener("click", () => {
                    st.strip = !st.strip;
                    contents.setAttribute("aria-pressed", st.strip ? "true" : "false");
                    paintPage();
                });
                const turn = (d: number): void => {
                    st.page = Math.max(1, Math.min(doc.pages, st.page + d));
                    paintPage();
                };
                const swatches = HIGHLIGHTS.map((color, n) =>
                    h("button.dk-sw.dk-c" + String(n), {
                        type: "button",
                        "aria-label": t("viewer.highlightIn", {
                            color: t("viewer.colors." + color),
                        }),
                        "aria-pressed": st.hl === n ? "true" : "false",
                        onclick: () => {
                            st.hl = n;
                            swatches.forEach((s, k) =>
                                s.setAttribute("aria-pressed", k === n ? "true" : "false")
                            );
                            paintPage();
                        },
                    })
                );
                viewer.appendChild(
                    h("div.dk-vbar", null, [
                        findWrap,
                        contents,
                        findNote,
                        h("span.d-grow"),
                        h(
                            "span.dk-hls",
                            { role: "group", "aria-label": t("viewer.highlight") },
                            swatches
                        ),
                        h("span.dk-pager", null, [
                            h("button", {
                                type: "button",
                                "aria-label": t("viewer.previous"),
                                html: LSIcon("chevron-left", 13),
                                onclick: () => turn(-1),
                            }),
                            pageBox,
                            h("span", { text: t("viewer.ofPages", { count: doc.pages }) }),
                            h("button", {
                                type: "button",
                                "aria-label": t("viewer.next"),
                                html: LSIcon("chevron-right", 13),
                                onclick: () => turn(1),
                            }),
                        ]),
                    ])
                );
                stripHost = h("div.dk-strip");
            }
            viewer.appendChild(h("div.dk-vbody", null, [stripHost, pageHost]));
            right.appendChild(h("div.dk-vwrap", null, [viewer]));
            paintPage();
        }
        function closeViewer(): void {
            st.view = null;
            paintRight();
        }
        function paintRight(): void {
            right.textContent = "";
            if (st.view) paintViewer(st.view);
            else paintList();
            ring();
        }

        /* ── Add a source ── */
        function paintAdd(): HTMLElement | null {
            scrim.textContent = "";
            scrim.hidden = !st.add;
            if (st.add) content.setAttribute("inert", "");
            else content.removeAttribute("inert");
            if (!st.add) return null;
            const close = h("button.dk-x", {
                type: "button",
                "aria-label": t("add.close"),
                html: LSIcon("x", 14),
                onclick: () => closeAdd(true),
            });
            scrim.appendChild(
                h(
                    "div.dk-add",
                    { "data-part": "add", role: "dialog", "aria-label": t("add.title") },
                    [
                        h("div.dk-addhead", null, [
                            h("span.d-h", { text: t("add.title") }),
                            h("span.d-grow"),
                            close,
                        ]),
                        h(
                            "div.dk-addbody",
                            null,
                            ADD.map(g =>
                                h("div.dk-addcol", null, [
                                    h("span.d-label", { text: t("add.groups." + g.g) }),
                                    ...g.items.map(it => {
                                        const label = t("add.items." + it.id + ".label");
                                        return h(
                                            "button.dk-additem",
                                            {
                                                type: "button",
                                                onclick: () => {
                                                    closeAdd(true);
                                                    if (it.go && opts.go) opts.go(it.go);
                                                    else
                                                        R.toast(
                                                            t("add.notes." + it.note, {
                                                                item: label,
                                                            })
                                                        );
                                                },
                                            },
                                            [
                                                ico(it, 15),
                                                h("span.dk-addtxt", null, [
                                                    h("b", { text: label }),
                                                    h("span.d-muted", {
                                                        text: t("add.items." + it.id + ".desc"),
                                                    }),
                                                ]),
                                            ]
                                        );
                                    }),
                                ])
                            )
                        ),
                    ]
                )
            );
            return close;
        }
        function openAdd(byUser: boolean): void {
            tl.cancel();
            st.add = true;
            st.menu = null;
            if (!st.view) paintRight();
            const close = paintAdd();
            if (byUser && close) close.focus({ preventScroll: true });
            ring();
        }
        function closeAdd(byUser: boolean): void {
            st.add = false;
            paintAdd();
            if (byUser) addBtn.focus({ preventScroll: true });
            ring();
        }

        /* A click elsewhere in the sample closes an open file menu; Escape closes whatever is on top. */
        function onClick(e: MouseEvent): void {
            if (st.menu == null || (e.target instanceof Element && e.target.closest(".dk-more")))
                return;
            st.menu = null;
            if (!st.view) paintRight();
        }
        function onKey(e: KeyboardEvent): void {
            if (e.key !== "Escape") return;
            if (st.add) closeAdd(true);
            else if (st.menu != null) {
                st.menu = null;
                paintRight();
            } else if (st.view) closeViewer();
        }
        root.addEventListener("click", onClick);
        root.addEventListener("keydown", onKey);

        function setStep(i: number, o?: StepOptions): void {
            tl.cancel();
            const instant = !!o?.instant || opts.reduced;
            st.step = i;
            st.add = i === 0;
            st.sec = 0;
            st.folder = null;
            st.type = "all";
            st.view = null;
            st.picked = [];
            st.menu = i === 4 ? 0 : null;
            st.extra = null;
            st.run = i === 1 && !instant ? [40, 14] : i === 1 ? [88, 57] : RUN_REST.slice();
            if (i === 3) {
                st.view = FILES[0] ?? null;
                st.page = REPORT.page;
                st.strip = wide();
                st.stripTab = "outline";
                st.find = "";
                st.hl = 0;
            }
            paintQueue();
            paintTree();
            paintAdd();
            paintRight();
            if (i === 1 && !instant) {
                tl.at(120, () => setRun([64, 38]));
                tl.at(1000, () => setRun([88, 57]));
                /* by now the bars have arrived; pin them there so nothing is left mid-transition */
                tl.at(1600, () => {
                    runBars.forEach(b => {
                        b.fill.style.transition = "none";
                    });
                });
            }
        }

        paintQueue();
        paintTree();
        paintAdd();
        paintRight();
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
