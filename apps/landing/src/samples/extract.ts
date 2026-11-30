/*
 * Extract sample: documents are rows, fields are columns, every value keeps
 * the sentence and page it came from. This file is the pattern the other
 * samples follow (see apps/landing/src/samples/README.md).
 * Steps match the Extract journey: 0 documents · 1 fields · 2 run · 3 evidence · 4 export.
 *
 * Words come from src/messages/<locale>/samples/extract.json through opts.t.
 * Names, numbers, codes and file names stay here; anything in a language
 * (labels, dates, durations, roles, places) is in the catalogue.
 */
import { LSIcon } from "./icons";
import { D, R, type Sample, type StepOptions } from "./runtime";

const h = R.h;
const esc = R.esc;

/** A value as it is (a name, a number, a code), a catalogue entry, or one the document lacks. */
type Value = string | { t: string } | null;
interface Doc {
    n: string;
    img?: boolean;
    v: Value[];
}
type SetId = "invoice" | "contract" | "resume";
interface SetDef {
    fields: string[];
    docs: Doc[];
}
interface Cell {
    r: number;
    c: number;
}

D.css(
    "extract",
    [
        ".dx-main{flex:1;min-width:0;display:flex;flex-direction:column}",
        ".dx-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line)}",
        ".dx-gridwrap{flex:1;min-height:150px;overflow:auto}",
        ".dx-grid td{white-space:nowrap}",
        ".dx-docname{display:flex;align-items:center;gap:6px;max-width:250px}",
        ".dx-doc{color:var(--ink);font-weight:500}",
        ".dx-cell{display:block;width:100%;padding:2px 6px;margin:-2px -6px;border-radius:var(--r-xs);text-align:left;color:var(--ink)}",
        ".dx-cell:hover{background:var(--accent-soft)}",
        ".dx-cell[aria-pressed=true]{background:var(--accent-soft);color:var(--accent-ink);box-shadow:inset 0 0 0 1px var(--accent)}",
        ".dx-nf{color:var(--ink-4);font-style:italic}",
        ".dx-evidence{border-top:1px solid var(--line);background:var(--bg-2);padding:10px 12px;display:flex;flex-direction:column;gap:6px;min-height:92px}",
        ".dx-foot{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:9px 12px;border-top:1px solid var(--line);position:relative}",
        ".dx-menu{position:absolute;left:12px;bottom:calc(100% - 4px);min-width:150px;padding:4px;background:var(--panel);border:1px solid var(--line);border-radius:var(--r-md);box-shadow:var(--shadow-3);z-index:3}",
        ".dx-menu button{display:flex;width:100%;gap:8px;align-items:center;padding:6px 8px;border-radius:var(--r-sm)}",
        ".dx-menu button:hover{background:var(--panel-2)}",
        ".dx-side{display:flex;flex-direction:column;gap:12px;padding:12px}",
        ".dx-docs{display:flex;flex-direction:column;gap:2px;padding:2px}",
        ".dx-docs label{display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:var(--r-sm);cursor:pointer;min-width:0}",
        ".dx-docs label:hover{background:var(--panel)}",
        ".dx-fields{display:flex;flex-wrap:wrap;gap:4px;padding:2px}",
        ".dx-block{display:flex;flex-direction:column;gap:6px;padding:4px}",
        "@container demo (max-width:560px){.dx-docs{max-height:96px;overflow:auto}.dx-evidence{min-height:0}}",
    ].join("")
);

/*
 * A value is either kept as it is (a name, a number, a code) or { t: key }, a
 * catalogue entry under sets.<set>.values. null is a value the document lacks.
 */
const SETS: Record<SetId, SetDef> = {
    invoice: {
        fields: ["vendor", "invoiceNumber", "invoiceDate", "totalAmount", "currency"],
        docs: [
            {
                n: "Northwind Logistics INV-2041.pdf",
                v: ["Northwind Logistics", "INV-2041", { t: "d0date" }, "4,180.00", "USD"],
            },
            {
                n: "Brightline Hosting 2026-08.pdf",
                v: ["Brightline Hosting", "BH-88213", { t: "d1date" }, "1,249.00", "USD"],
            },
            {
                n: "Harbor Print Co 7731.pdf",
                v: ["Harbor Print Co", "7731", { t: "d2date" }, "612.40", "USD"],
            },
            {
                n: "Atlas Legal Aug retainer.pdf",
                v: ["Atlas Legal LLP", null, { t: "d3date" }, "6,500.00", "USD"],
            },
            {
                n: "Kestrel Analytics Q3.pdf",
                v: ["Kestrel Analytics", "KA-0193", { t: "d4date" }, "2,900.00", "EUR"],
            },
            {
                n: "scan_0092.jpg",
                img: true,
                v: ["Mesa Courier", "44017", { t: "d5date" }, "318.75", "USD"],
            },
        ],
    },
    contract: {
        fields: ["parties", "effectiveDate", "term", "governingLaw", "terminationNotice"],
        docs: [
            {
                n: "Northwind MSA.pdf",
                v: [
                    { t: "d0parties" },
                    { t: "d0date" },
                    { t: "d0term" },
                    { t: "d0law" },
                    { t: "d0notice" },
                ],
            },
            {
                n: "Brightline hosting agreement.pdf",
                v: [
                    { t: "d1parties" },
                    { t: "d1date" },
                    { t: "d1term" },
                    { t: "d1law" },
                    { t: "d1notice" },
                ],
            },
            {
                n: "Harbor Print order terms.docx",
                v: [{ t: "d2parties" }, { t: "d2date" }, { t: "d2term" }, { t: "d2law" }, null],
            },
            {
                n: "Kestrel data licence.pdf",
                v: [
                    { t: "d3parties" },
                    { t: "d3date" },
                    { t: "d3term" },
                    { t: "d3law" },
                    { t: "d3notice" },
                ],
            },
            {
                n: "Mesa Courier SLA photo.jpg",
                img: true,
                v: [
                    { t: "d4parties" },
                    { t: "d4date" },
                    { t: "d4term" },
                    { t: "d4law" },
                    { t: "d4notice" },
                ],
            },
        ],
    },
    resume: {
        fields: ["name", "email", "currentRole", "yearsOfExperience", "skills"],
        docs: [
            {
                n: "Dana Whitfield.pdf",
                v: [
                    "Dana Whitfield",
                    "dana.whitfield@example.com",
                    { t: "d0role" },
                    "9",
                    { t: "d0skills" },
                ],
            },
            {
                n: "Ravi Menon.pdf",
                v: [
                    "Ravi Menon",
                    "ravi.menon@example.com",
                    { t: "d1role" },
                    "6",
                    { t: "d1skills" },
                ],
            },
            {
                n: "Priya Castellan.docx",
                v: [
                    "Priya Castellan",
                    "priya.c@example.com",
                    { t: "d2role" },
                    "8",
                    { t: "d2skills" },
                ],
            },
            {
                n: "Sam Okafor.pdf",
                v: ["Sam Okafor", null, { t: "d3role" }, "11", { t: "d3skills" }],
            },
            {
                n: "Noor Haddad.pdf",
                v: [
                    "Noor Haddad",
                    "noor.haddad@example.com",
                    { t: "d4role" },
                    "5",
                    { t: "d4skills" },
                ],
            },
        ],
    },
};
const PARTS = ["documents", "fields", "run", "evidence", "export"];
const SET_IDS = Object.keys(SETS) as SetId[];

const sample: Sample = {
    steps: 5,
    mount: function (root, opts) {
        const t = opts.t;
        const st: {
            set: SetId;
            off: Record<number, boolean>;
            cols: boolean;
            filled: number;
            sel: Cell | null;
            menu: boolean;
            step: number;
        } = {
            set: "invoice",
            off: {},
            cols: true,
            filled: 99,
            sel: { r: 1, c: 3 },
            menu: false,
            step: 3,
        };
        const tl = D.timeline();
        const frame = D.frame(root, {
            icon: "table-2",
            title: t("app.title"),
            tabs: [t("app.tabTables"), t("app.tabNew")],
            active: 1,
        });
        const side = h("div.d-side.dx-side");
        const main = h("div.dx-main");
        frame.body.appendChild(side);
        frame.body.appendChild(main);

        function data(): SetDef {
            return SETS[st.set];
        }
        function rows(): Doc[] {
            return data().docs.filter((_, i) => !st.off[i]);
        }
        function value(v: Value): string {
            if (v == null) return "";
            return typeof v === "object" ? t("sets." + st.set + ".values." + v.t) : v;
        }
        function fieldLabel(k: string): string {
            return t("sets." + st.set + ".fields." + k);
        }

        function paintSide(): void {
            const d = data();
            side.textContent = "";
            side.appendChild(
                h("div.dx-block", null, [
                    h("div.d-row", null, [
                        h("span.d-label", { text: t("side.documents") }),
                        h("span.d-muted.d-small", { text: t("side.documentsNote") }),
                    ]),
                    h(
                        "div.dx-docs",
                        { "data-part": "documents" },
                        d.docs.map(function (doc, i) {
                            const id = "dx-doc-" + st.set + "-" + i;
                            return h("label", { for: id }, [
                                h("input.d-check", {
                                    type: "checkbox",
                                    id: id,
                                    checked: !st.off[i],
                                    onchange: function (e: Event) {
                                        st.off[i] = !(e.target as HTMLInputElement).checked;
                                        st.sel = null;
                                        paintMain();
                                    },
                                }),
                                h("span.d-trunc", { text: doc.n }),
                            ]);
                        })
                    ),
                ])
            );
            const seg = h(
                "div.d-seg",
                { role: "group", "aria-label": t("side.startFrom") },
                SET_IDS.map(function (k) {
                    return h("button", {
                        type: "button",
                        "aria-pressed": st.set === k ? "true" : "false",
                        text: t("sets." + k + ".label"),
                        onclick: function () {
                            tl.cancel();
                            st.set = k;
                            st.off = {};
                            st.sel = st.filled ? { r: 1, c: 3 } : null;
                            paint();
                        },
                    });
                })
            );
            side.appendChild(
                h("div.dx-block", null, [
                    h("div.d-row", null, [
                        h("span.d-label", { text: t("side.fields") }),
                        h("span.d-muted.d-small", { text: t("side.fieldsNote") }),
                    ]),
                    h("div.d-col", { "data-part": "fields", style: "gap:6px;padding:2px" }, [
                        h("span.d-muted.d-small", { text: t("side.startFrom") }),
                        seg,
                        h(
                            "div.dx-fields",
                            null,
                            d.fields.map(function (k) {
                                return h("span.d-chip", { text: fieldLabel(k) });
                            })
                        ),
                    ]),
                ])
            );
            side.appendChild(
                h("div.dx-block", null, [
                    h("button.d-btn.d-btn--primary", {
                        type: "button",
                        "data-part": "run",
                        html: LSIcon("play", 13) + "<span>" + esc(t("side.run")) + "</span>",
                        onclick: function () {
                            run(rows().length, true);
                        },
                    }),
                    h("span.d-muted.d-small", { text: t("side.runNote") }),
                ])
            );
        }

        /** The sentence a value came from, with the value marked. */
        function quoteFor(k: string, v: string): string {
            const parts = t("sets." + st.set + ".quotes." + k, { v: "\u0001" }).split("\u0001");
            return esc(parts[0]) + "<mark>" + esc(v) + "</mark>" + esc(parts[1]);
        }

        function paintMain(): void {
            const d = data();
            const list = rows();
            const filled = Math.min(st.filled, list.length);
            main.textContent = "";
            const status =
                !st.cols || !filled
                    ? h("span.d-badge", { text: t("grid.documents", { count: list.length }) })
                    : filled < list.length
                      ? h("span.d-badge.d-badge--accent", {
                            text: t("grid.reading", { finished: filled, total: list.length }),
                        })
                      : h("span.d-badge.d-badge--ok", {
                            html:
                                LSIcon("check", 11) +
                                "<span>" +
                                esc(t("grid.read", { count: list.length })) +
                                "</span>",
                        });
            main.appendChild(
                h("div.dx-head", null, [
                    h("span.d-h.d-trunc", { text: t("sets." + st.set + ".table") }),
                    h("span.d-grow"),
                    status,
                ])
            );

            const head = h("tr", null, [h("th", { text: t("grid.document") })]);
            if (st.cols)
                d.fields.forEach(function (k) {
                    head.appendChild(h("th", { text: fieldLabel(k) }));
                });
            const body = h("tbody");
            list.forEach(function (doc, r) {
                const tr = h("tr", null, [
                    h("td", { title: doc.n }, [
                        h("div.dx-docname", null, [
                            h("span.dx-doc.d-trunc", { text: doc.n }),
                            doc.img && r < filled && st.cols
                                ? h("span.d-badge.d-badge--info", { text: t("grid.readFromImage") })
                                : null,
                        ]),
                    ]),
                ]);
                if (st.cols)
                    d.fields.forEach(function (k, c) {
                        const td = h("td");
                        if (r >= filled)
                            td.appendChild(
                                h("div.d-skel", {
                                    style:
                                        "width:" +
                                        (38 + ((r * 7 + c * 13) % 40)) +
                                        "%;margin:5px 0",
                                })
                            );
                        else if (doc.v[c] == null)
                            td.appendChild(h("span.dx-nf", { text: t("grid.notFound") }));
                        else
                            td.appendChild(
                                h("button.dx-cell", {
                                    type: "button",
                                    "aria-pressed":
                                        st.sel && st.sel.r === r && st.sel.c === c
                                            ? "true"
                                            : "false",
                                    text: value(doc.v[c]),
                                    onclick: function () {
                                        st.sel = { r: r, c: c };
                                        paintMain();
                                    },
                                })
                            );
                        tr.appendChild(td);
                    });
                body.appendChild(tr);
            });
            main.appendChild(
                h("div.dx-gridwrap.d-scroll", null, [
                    h("table.d-table.dx-grid", null, [h("thead", null, [head]), body]),
                ])
            );

            const ev = h("div.dx-evidence", { "data-part": "evidence", "aria-live": "polite" });
            const sel = st.sel;
            const doc = sel && sel.r < filled ? list[sel.r] : undefined;
            const k = sel ? d.fields[sel.c] : undefined;
            const picked = sel && doc && k ? doc.v[sel.c] : null;
            if (sel && doc && k && picked != null) {
                const page = ((sel.r + sel.c) % 3) + 1;
                ev.appendChild(
                    h("div.d-row", null, [
                        h("span.d-label", { text: fieldLabel(k) }),
                        h("span.d-muted.d-small.d-trunc.d-grow", { text: doc.n }),
                        h("span.d-badge", { text: t("evidence.page", { page: page }) }),
                        h("button.d-btn.d-btn--ghost", {
                            type: "button",
                            html:
                                "<span>" +
                                esc(t("evidence.openSource")) +
                                "</span>" +
                                LSIcon("arrow-up-right", 12),
                            onclick: function () {
                                R.toast(t("evidence.openSourceNote", { doc: doc.n, page: page }));
                            },
                        }),
                    ])
                );
                ev.appendChild(h("p.d-quote", { html: quoteFor(k, value(picked)) }));
            } else {
                ev.appendChild(h("p.d-muted", { text: t("evidence.hint") }));
            }
            main.appendChild(ev);

            const foot = h("div.dx-foot", { "data-part": "export" });
            if (st.menu)
                foot.appendChild(
                    h("div.dx-menu", { role: "menu" }, [
                        h("button", {
                            type: "button",
                            role: "menuitem",
                            html:
                                LSIcon("file-text", 13) +
                                "<span>" +
                                esc(t("export.csv")) +
                                "</span>",
                            onclick: closeMenu,
                        }),
                        h("button", {
                            type: "button",
                            role: "menuitem",
                            html:
                                LSIcon("file-spreadsheet", 13) +
                                "<span>" +
                                esc(t("export.xlsx")) +
                                "</span>",
                            onclick: closeMenu,
                        }),
                    ])
                );
            foot.appendChild(
                h("button.d-btn", {
                    type: "button",
                    "aria-expanded": st.menu ? "true" : "false",
                    html:
                        LSIcon("download", 13) +
                        "<span>" +
                        esc(t("export.export")) +
                        "</span>" +
                        LSIcon("chevron-down", 12),
                    onclick: function () {
                        st.menu = !st.menu;
                        paintMain();
                    },
                })
            );
            foot.appendChild(
                h("button.d-btn", {
                    type: "button",
                    html: LSIcon("zap", 13) + "<span>" + esc(t("actions.ask")) + "</span>",
                    onclick: function () {
                        opts.go?.("chat");
                    },
                })
            );
            foot.appendChild(
                h("button.d-btn.d-btn--ghost", {
                    type: "button",
                    html: LSIcon("share-2", 13) + "<span>" + esc(t("actions.share")) + "</span>",
                    onclick: function () {
                        opts.go?.("sharing");
                    },
                })
            );
            main.appendChild(foot);
            D.focus(root, PARTS[st.step]);
        }
        function closeMenu(): void {
            st.menu = false;
            paintMain();
            R.toast(t("export.note"));
        }
        function paint(): void {
            paintSide();
            paintMain();
        }

        /** Fill rows one by one up to `to`, then stop. Nothing runs afterwards. */
        function run(to: number, user: boolean): void {
            tl.cancel();
            st.cols = true;
            st.filled = 0;
            st.sel = null;
            st.menu = false;
            paintMain();
            for (let n = 1; n <= to; n++)
                tl.at(n * 260, function () {
                    st.filled = n;
                    if (user && n === to) st.sel = { r: 1, c: 3 };
                    paintMain();
                });
        }

        function setStep(i: number, o?: StepOptions): void {
            tl.cancel();
            st.step = i;
            st.menu = false;
            const n = rows().length;
            if (i === 0) {
                st.cols = false;
                st.filled = 0;
                st.sel = null;
            } else if (i === 1) {
                st.cols = true;
                st.filled = 0;
                st.sel = null;
            } else if (i === 2) {
                st.cols = true;
                if (o?.instant) {
                    st.filled = Math.min(4, n);
                    st.sel = null;
                } else {
                    run(Math.min(4, n), false);
                    return;
                }
            } else {
                st.cols = true;
                st.filled = n;
                st.sel = { r: 1, c: 3 };
                st.menu = i === 4;
            }
            paintMain();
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
