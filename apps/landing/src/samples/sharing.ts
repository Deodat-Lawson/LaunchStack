/*
 * Team and sharing sample: a folder starts private, is shared with people and
 * a group, one file gets a public link, and an invite link brings people in.
 * Steps match the Team and sharing journey: 0 private · 1 share · 2 public · 3 invite.
 *
 * Words come from src/messages/<locale>/samples/sharing.json through opts.t.
 * Names of people, groups and files, emails and addresses stay here; folder
 * names (words), dates and sentences in documents are in the catalogue.
 */
import { LSIcon } from "./icons";
import { D, R, type Sample, type StepOptions } from "./runtime";

const h = R.h;
const esc = R.esc;

D.css(
    "sharing",
    [
        /* Sources rail. If a host gives the window less height than it needs, rail and screen scroll inside it (the whole body on a phone). */
        ".dh-rail{display:flex;flex-direction:column;padding:8px;min-height:0;overflow:auto}",
        ".dh-rail>*{flex-shrink:0}",
        ".dh-railbox{display:flex;flex-direction:column;gap:9px;padding:4px 2px 6px}",
        ".dh-railtabs{display:flex;gap:2px;padding:0 2px}",
        ".dh-sec{display:flex;flex-direction:column;gap:1px}",
        ".dh-sechead{padding:0 6px 3px}",
        ".dh-node{display:flex;align-items:center;gap:6px;padding:3px 6px;border-radius:var(--r-sm);min-width:0;color:var(--ink-2)}",
        ".dh-node svg{color:var(--ink-3)}",
        ".dh-node.is-new{background:var(--panel);box-shadow:inset 0 0 0 1px var(--line);color:var(--ink);font-weight:500}",
        ".dh-kid{padding-left:22px}",
        ".dh-note{display:inline-flex;align-items:center;gap:3px;margin-left:auto;flex-shrink:0;font-size:11px;font-weight:400;color:var(--ink-3);white-space:nowrap}",
        ".dh-inh{display:flex;align-items:center;gap:4px;padding:0 6px 2px 41px;font-size:11px;color:var(--ink-3);min-width:0}",
        /* Main area: the Team tab, with a dialog over it on two steps */
        ".dh-main{flex:1;min-width:0;min-height:0;overflow:auto;display:flex;flex-direction:column}",
        ".dh-stage{flex:1 0 auto;display:grid;min-width:0}",
        ".dh-stage>*{grid-area:1/1;min-width:0}",
        ".dh-people{display:flex;flex-direction:column;gap:10px;padding:12px 14px}",
        ".dh-plist{border:1px solid var(--line);border-radius:var(--r-md);background:var(--panel)}",
        ".dh-pname{color:var(--ink);font-weight:500;flex-shrink:0;max-width:60%}",
        ".dh-scrim{background:var(--scrim);z-index:1}",
        ".dh-wrap{display:flex;align-items:center;justify-content:center;padding:12px;position:relative;z-index:2}",
        ".dh-dialog{width:min(440px,100%);display:flex;flex-direction:column;gap:10px;padding:14px;background:var(--panel);border:1px solid var(--line);box-shadow:var(--shadow-3)}",
        ".d-root .dh-dialog{border-radius:var(--r-md)}",
        ".dh-dhead{display:flex;gap:10px;align-items:flex-start;min-width:0}",
        ".dh-dicon{width:28px;height:28px;border-radius:var(--r-sm);background:var(--accent-soft);color:var(--accent-ink);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}",
        ".dh-arow{display:flex;align-items:center;gap:8px;padding:5px 0;min-width:0}",
        ".dh-arow+.dh-arow{border-top:1px solid var(--line-2)}",
        ".dh-who{flex:1;min-width:0;display:flex;flex-direction:column;line-height:1.3}",
        ".dh-who b{font-weight:500;color:var(--ink)}",
        ".dh-sel{padding:3px 4px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--panel);color:var(--ink);font-size:12px;max-width:100%}",
        ".dh-status{min-height:17px}",
        /* Public link */
        ".dh-pub{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--line);background:var(--panel)}",
        ".d-root .dh-pub{border-radius:var(--r-md)}",
        ".dh-linkrow{display:flex;flex-wrap:wrap;gap:6px;align-items:center}",
        ".dh-addr{font-family:var(--font-mono);font-variant-ligatures:none;font-size:11px;padding:5px 8px;overflow-wrap:anywhere;user-select:all;-webkit-user-select:all}",
        ".dh-linkrow .d-btn.is-on{border-color:var(--accent);color:var(--accent-ink);background:var(--accent-soft)}",
        ".dh-prev{display:flex;flex-direction:column;gap:3px;min-width:0;min-height:68px;padding:7px 10px;border:1px solid var(--line-2);border-radius:var(--r-sm);background:var(--bg-2)}",
        ".dh-md{font-family:var(--font-mono);font-variant-ligatures:none;font-size:11px;line-height:1.5;color:var(--ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
        ".dh-md:first-of-type{color:var(--ink);font-weight:500}",
        ".dh-pagehead{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;min-width:0}",
        ".dh-pagehead b{font-weight:600}",
        ".dh-opts{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}",
        ".dh-opt{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ink-2)}",
        ".dh-toggle{display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;color:var(--ink-2)}",
        ".dh-sw{appearance:none;-webkit-appearance:none;width:28px;height:16px;margin:0;border-radius:var(--r-full);flex-shrink:0;cursor:pointer;background:radial-gradient(circle at 8px 50%,var(--panel) 5px,transparent 5.6px),var(--ink-4)}",
        ".dh-sw:checked{background:radial-gradient(circle at 20px 50%,var(--accent-fg) 5px,transparent 5.6px),var(--accent)}",
        ".dh-dim{display:flex;flex-direction:column;gap:8px;min-width:0;transition:opacity .2s var(--ease)}",
        ".dh-pub.is-off .dh-dim{opacity:.38;pointer-events:none}",
        /* Invite link and activity */
        ".dh-invite{display:flex;gap:20px;align-items:flex-start;padding:14px}",
        ".dh-invite>.d-card{flex:1 1 0;display:flex;flex-direction:column;gap:8px}",
        ".dh-invite>.d-card:first-child{flex-grow:1.18}",
        ".d-root .dh-invite>.d-card{border-radius:var(--r-md)}",
        ".dh-fields{display:grid;grid-template-columns:1fr 1fr;gap:8px}",
        ".dh-field{display:flex;flex-direction:column;gap:3px;min-width:0;font-size:11px;color:var(--ink-3)}",
        ".dh-field--wide{grid-column:1/-1}",
        ".dh-field .d-input,.dh-field .dh-sel{width:100%;font-size:12px;padding:4px 6px}",
        ".dh-terms{color:var(--ink-2)}",
        ".dh-act{display:flex;gap:8px;align-items:flex-start;padding:6px 0;min-width:0}",
        ".dh-act+.dh-act{border-top:1px solid var(--line-2)}",
        ".dh-act p{flex:1;min-width:0;color:var(--ink-2);line-height:1.4;font-size:12.5px;overflow-wrap:anywhere}",
        ".dh-act b{color:var(--ink);font-weight:600}",
        ".dh-act i{font-style:normal;font-weight:500;color:var(--ink)}",
        ".dh-when{font-size:11px;color:var(--ink-3);white-space:nowrap;padding-top:2px}",
        /* Too narrow for rail and screen side by side: the rail shows only on the step that is about it */
        "@container demo (max-width:800px){.dh-body--main .dh-rail{display:none}}",
        "@container demo (max-width:560px){.dh-win{--d-h:620px}.dh-body{overflow:auto}.dh-rail,.dh-main{flex:none;overflow:visible}.dh-body--main .dh-main{flex:1 0 auto}.dh-people .d-item .d-grow{display:none}.dh-pname{max-width:none;flex:1}.dh-invite{flex-direction:column;align-items:stretch;padding:12px}.dh-invite>.d-card{flex:none}}",
    ].join("")
);

const WORKSPACE = "Acme";
const FOLDER = "Board pack";
const FILE = "Q3 board deck.pdf";
const DOC_TITLE = "Q3 board deck";
const PUBLIC_URL = "https://app.example/s/public-link-sample-token";
const JOIN_URL = "https://app.example/join/sample-join-token";

type Role = "owner" | "admin" | "member" | "viewer" | "guest";
interface Person {
    name: string;
    ini: string;
    mail: string;
    role: Role;
    you?: boolean;
}
const PEOPLE: Person[] = [
    { name: "Jamie Davis", ini: "JD", mail: "jamie.davis@example.com", role: "owner", you: true },
    { name: "Dana Whitfield", ini: "DW", mail: "dana.whitfield@example.com", role: "admin" },
    { name: "Ravi Menon", ini: "RM", mail: "ravi.menon@example.com", role: "member" },
    { name: "Priya Castellan", ini: "PC", mail: "priya.castellan@example.com", role: "member" },
    { name: "Sam Okafor", ini: "SO", mail: "sam.okafor@example.com", role: "viewer" },
    { name: "Noor Haddad", ini: "NH", mail: "noor.haddad@example.com", role: "guest" },
];
type Level = "view" | "edit" | "manage";
const LEVELS: Level[] = ["view", "edit", "manage"];
type Expiry = "never" | "7" | "30";
const EXPIRY: Expiry[] = ["never", "7", "30"];
/** The roles an invite link can hand out. */
const JOIN_ROLES: Role[] = ["member", "viewer", "guest"];

/** Newest first, in the product's own sentence forms. */
interface Activity {
    ini: string;
    actor: string;
    kind: "publicLinkOn" | "sharedWith" | "added" | "createdFolder";
    name: string;
    names?: [string] | [string, string];
    ago: "minutes" | "hours";
    n: number;
}
const ACTIVITY: Activity[] = [
    { ini: "JD", actor: "Jamie", kind: "publicLinkOn", name: FILE, ago: "minutes", n: 5 },
    {
        ini: "DW",
        actor: "Dana",
        kind: "sharedWith",
        name: FOLDER,
        names: ["Finance"],
        ago: "hours",
        n: 2,
    },
    {
        ini: "JD",
        actor: "Jamie",
        kind: "sharedWith",
        name: FOLDER,
        names: ["Dana", "Ravi"],
        ago: "hours",
        n: 3,
    },
    { ini: "JD", actor: "Jamie", kind: "added", name: FILE, ago: "hours", n: 3 },
    { ini: "JD", actor: "Jamie", kind: "createdFolder", name: FOLDER, ago: "hours", n: 3 },
];
const PARTS = ["private", "share", "public", "invite"];

function svg(name: string, size = 13): Node {
    const box = document.createElement("span");
    box.innerHTML = LSIcon(name, size);
    return box.firstChild ?? box;
}

const sample: Sample = {
    steps: 4,
    mount(root, opts) {
        const t = opts.t;
        // Folder names are words, so they come from the catalogue; FOLDER stays the shared one's id.
        const folder = t("folders.boardPack");
        const named = (name: string) => (name === FOLDER ? folder : name);
        const tl = D.timeline();
        const st: {
            step: number;
            levels: Record<"dana" | "ravi" | "finance", Level>;
            link: { on: boolean; ai: boolean; exp: Expiry; dl: boolean; n: number };
            join: { role: Role; days: string; uses: string; approval: boolean };
        } = {
            step: 1,
            levels: { dana: "manage", ravi: "view", finance: "view" },
            link: { on: true, ai: false, exp: "never", dl: true, n: 1 },
            join: { role: "member", days: "7", uses: "25", approval: true },
        };
        const frame = D.frame(root, {
            icon: "users-round",
            title: t("app.title"),
            tabs: [t("app.people"), t("app.groups"), t("app.activity")],
            active: 0,
        });
        frame.win.classList.add("dh-win");
        frame.body.classList.add("dh-body");
        const rail = h("div.d-side.dh-rail");
        const railBox = h("div.dh-railbox", { "data-part": "private" });
        const main = h("div.dh-main");
        rail.appendChild(railBox);
        frame.body.appendChild(rail);
        frame.body.appendChild(main);

        /**
         * A translated sentence with some of its values drawn as elements: the
         * sentence is formatted with a marker for each, then split on them.
         */
        function rich(
            key: string,
            values: Record<string, string | number>,
            nodes: Record<string, Node>
        ): Node[] {
            const marks = new Map<string, Node>();
            const all: Record<string, string | number> = { ...values };
            Object.keys(nodes).forEach((k, i) => {
                const mark = String.fromCharCode(0xe000 + i);
                const node = nodes[k];
                if (node) marks.set(mark, node);
                all[k] = mark;
            });
            return t(key, all)
                .split(/([\uE000-\uE00F])/)
                .filter(Boolean)
                .map(part => marks.get(part) ?? document.createTextNode(part));
        }

        /* ── Sources rail: Workspace, Shared, Private ─────────────────── */
        function node(icon: string, name: string, extra?: Node | null, cls?: string): HTMLElement {
            return h("div.dh-node" + (cls ?? ""), null, [
                svg(icon),
                h("span.d-trunc", { text: name }),
                extra ?? null,
            ]);
        }
        function note(icon: string, text: string): HTMLElement {
            return h("span.dh-note", null, [svg(icon, 11), text]);
        }
        function glyph(icon: string, label: string): HTMLElement {
            return h("span.dh-note", { role: "img", "aria-label": label, title: label }, [
                svg(icon, 11),
            ]);
        }
        function boardPack(shared: boolean): HTMLElement[] {
            const linkOn = st.step >= 2 && st.link.on;
            return [
                node(
                    "folder-open",
                    folder,
                    shared
                        ? note("users", t("rail.sharedWith", { count: 3 }))
                        : note("lock", t("rail.onlyYou")),
                    ".is-new"
                ),
                node(
                    "file-text",
                    FILE,
                    linkOn ? glyph("globe", t("rail.publicLinkOn")) : null,
                    ".dh-kid"
                ),
                h("div.dh-inh", null, [
                    svg("corner-down-right", 11),
                    h("span.d-trunc", { text: t("rail.sameAs", { folder }) }),
                ]),
            ];
        }
        function section(title: string, kids: HTMLElement[]): HTMLElement {
            return h("div.dh-sec", null, [h("div.dh-sechead.d-label", { text: title }), ...kids]);
        }
        function paintRail(): void {
            const shared = st.step >= 1;
            railBox.textContent = "";
            railBox.appendChild(
                h("div.dh-railtabs", null, [h("span.d-tab.is-on", { text: t("rail.sources") })])
            );
            railBox.appendChild(
                section(t("rail.workspace"), [
                    node("folder", t("folders.handbook")),
                    node("folder", t("folders.productSpecs")),
                ])
            );
            railBox.appendChild(
                section(t("rail.shared"), [
                    node(
                        "folder",
                        t("folders.pricingReview"),
                        glyph("users", t("rail.sharedWithSpecific"))
                    ),
                    ...(shared ? boardPack(true) : []),
                ])
            );
            railBox.appendChild(
                section(t("rail.private"), [
                    ...(shared ? [] : boardPack(false)),
                    node("file-text", "Notes for Monday.md", glyph("lock", t("rail.onlyYou"))),
                ])
            );
        }

        /* ── Team › People, the screen behind everything ──────────────── */
        function peopleView(hidden: boolean): HTMLElement {
            return h("div.dh-people", { "aria-hidden": hidden ? "true" : null }, [
                h("div.d-col", null, [
                    h("span.d-h", { text: t("people.title") }),
                    h("span.d-muted.d-small", { text: t("people.sub", { count: PEOPLE.length }) }),
                ]),
                h(
                    "div.d-list.dh-plist",
                    null,
                    PEOPLE.map(p =>
                        h("div.d-item", null, [
                            h("span.d-avatar", { text: p.ini }),
                            h("span.dh-pname.d-trunc", null, [
                                p.name,
                                p.you ? h("span.d-muted", { text: t("people.you") }) : null,
                            ]),
                            h("span.d-muted.d-small.d-trunc.d-grow", { text: p.mail }),
                            h("span.d-badge", { text: t("roles." + p.role) }),
                        ])
                    )
                ),
            ]);
        }

        function select<V extends string>(
            label: string,
            options: [V, string][],
            value: V,
            onchange: (v: V) => void
        ): HTMLSelectElement {
            const el = h(
                "select.dh-sel",
                { "aria-label": label },
                options.map(([v, text]) => h("option", { value: v, selected: v === value, text }))
            ) as HTMLSelectElement;
            el.addEventListener("change", () => {
                const picked = options.find(([v]) => v === el.value);
                if (picked) onchange(picked[0]);
            });
            return el;
        }
        function toggle(
            label: string,
            on: boolean,
            onchange: (on: boolean) => void
        ): { box: HTMLInputElement; el: HTMLElement } {
            const box = h("input.dh-sw", {
                type: "checkbox",
                role: "switch",
                checked: on,
            }) as HTMLInputElement;
            box.addEventListener("change", () => onchange(box.checked));
            return { box, el: h("label.dh-toggle", null, [box, h("span", { text: label })]) };
        }
        /** A read-only address. Not an <input>, so it wraps on a narrow screen and its ending always shows. */
        function address(label: string, text?: string): HTMLElement {
            return h("div.d-input.dh-addr", {
                role: "textbox",
                "aria-readonly": "true",
                "aria-label": label,
                tabindex: "0",
                text: text ?? "",
            });
        }
        function dialogHead(icon: string, title: string, sub: string): HTMLElement {
            return h("div.dh-dhead", null, [
                h("span.dh-dicon", { html: LSIcon(icon, 15) }),
                h("div.d-col", null, [
                    h("span.d-h", { text: title }),
                    h("span.d-muted.d-small", { text: sub }),
                ]),
            ]);
        }

        /* ── Step 1: Share “Board pack” ───────────────────────────────── */
        function shareDialog(): HTMLElement {
            const who = new Intl.ListFormat(opts.locale, { type: "conjunction" }).format([
                "Dana",
                "Ravi",
                "Finance",
            ]);
            const status = h("p.dh-status.d-small.d-muted", {
                "aria-live": "polite",
                text: t("share.youAnd", { who }),
            });
            const levels: [Level, string][] = LEVELS.map(l => [l, t("levels." + l)]);
            function row(
                avatar: HTMLElement,
                name: string,
                sub: string,
                key: keyof typeof st.levels | null
            ): HTMLElement {
                return h("div.dh-arow", null, [
                    avatar,
                    h("div.dh-who", null, [
                        h("b.d-trunc", { text: name }),
                        h("span.d-muted.d-small.d-trunc", { text: sub }),
                    ]),
                    key
                        ? select(t("share.levelFor", { name }), levels, st.levels[key], v => {
                              st.levels[key] = v;
                              status.textContent = t("share.saved", { name: folder });
                          })
                        : h("span.d-muted.d-small", { text: t("share.owner") }),
                ]);
            }
            const add = h("input.d-input", {
                type: "text",
                placeholder: t("share.addPlaceholder"),
                "aria-label": t("share.addLabel"),
                autocomplete: "off",
            }) as HTMLInputElement;
            add.addEventListener("keydown", e => {
                if (e.key !== "Enter" || !add.value.trim()) return;
                add.value = "";
                R.toast(t("share.addNote"));
            });
            return h(
                "div.dh-dialog",
                {
                    role: "group",
                    "aria-label": t("share.title", { name: folder }),
                    "data-part": "share",
                },
                [
                    dialogHead(
                        "folder-open",
                        t("share.title", { name: folder }),
                        t("share.folderNote")
                    ),
                    add,
                    h("div.d-col", null, [
                        h("span.d-label", { text: t("share.withAccess") }),
                        row(
                            h("span.d-avatar", { text: "JD" }),
                            t("share.nameYou", { name: "Jamie Davis" }),
                            "jamie.davis@example.com",
                            null
                        ),
                        row(
                            h("span.d-avatar", { text: "DW" }),
                            "Dana Whitfield",
                            "dana.whitfield@example.com",
                            "dana"
                        ),
                        row(
                            h("span.d-avatar", { text: "RM" }),
                            "Ravi Menon",
                            "ravi.menon@example.com",
                            "ravi"
                        ),
                        row(
                            h("span.d-avatar", { html: LSIcon("users", 12) }),
                            "Finance",
                            t("share.group", { count: 3, name: "Dana" }),
                            "finance"
                        ),
                    ]),
                    status,
                ]
            );
        }

        /* ── Step 2: the file's own dialog, with its public link ──────── */
        function publicDialog(): HTMLElement {
            const L = st.link;
            const field = address(t("publicLink.address"));
            const prev = h("div.dh-prev", { role: "group", "aria-live": "polite" });
            const status = h("p.dh-status.d-small.d-muted.d-grow", {
                "aria-live": "polite",
                text: t("publicLink.appliesNow"),
            });
            const copyPage = h("button.d-btn", {
                type: "button",
                html: LSIcon("copy", 13) + "<span>" + esc(t("publicLink.copy")) + "</span>",
            }) as HTMLButtonElement;
            const copyAi = h("button.d-btn", {
                type: "button",
                title: t("publicLink.copyForAiHint"),
                html: LSIcon("bot", 13) + "<span>" + esc(t("publicLink.copyForAi")) + "</span>",
            }) as HTMLButtonElement;
            copyPage.addEventListener("click", () => copy(false));
            copyAi.addEventListener("click", () => copy(true));
            const expiry = select(
                t("publicLink.expires"),
                EXPIRY.map((e): [Expiry, string] => [e, t("publicLink.expiry." + e)]),
                L.exp,
                v => {
                    L.exp = v;
                    status.textContent =
                        v === "never"
                            ? t("publicLink.expiryRemoved")
                            : t("publicLink.expiryUpdated", {
                                  date: t("publicLink.expiresOn." + v),
                              });
                }
            );
            const download = toggle(t("publicLink.allowDownload"), L.dl, on => {
                L.dl = on;
                status.textContent = on
                    ? t("publicLink.downloadOn", { name: FILE })
                    : t("publicLink.downloadOff", { name: FILE });
                paintPrev();
            });
            const power = h("button.d-btn", { type: "button" });
            power.addEventListener("click", () => {
                L.on = !L.on;
                if (L.on) {
                    L.n += 1; // a new link has a different address and no expiry
                    L.exp = "never";
                    expiry.value = "never";
                }
                L.ai = false;
                status.textContent = L.on
                    ? t("publicLink.created", { name: FILE })
                    : t("publicLink.turnedOff", { name: FILE });
                sync();
                paintRail();
                D.focus(root, PARTS[st.step]);
            });
            const sec = h("div.dh-pub", { "data-part": "public" }, [
                h("div.d-row", null, [h("span.d-label", { text: t("publicLink.title") })]),
                h("p.d-muted.d-small", { text: t("publicLink.explainer") }),
                h("div.dh-dim", null, [
                    field,
                    h("div.dh-linkrow", null, [copyPage, copyAi]),
                    prev,
                    h("div.dh-opts", null, [
                        h("label.dh-opt", null, [
                            h("span", { text: t("publicLink.expires") }),
                            expiry,
                        ]),
                        download.el,
                    ]),
                ]),
                h("div.d-row", null, [status, power]),
            ]);
            function copy(ai: boolean): void {
                L.ai = ai;
                sync();
                R.toast(ai ? t("publicLink.copyForAiNote") : t("publicLink.copyNote"));
            }
            function paintPrev(): void {
                prev.textContent = "";
                prev.setAttribute(
                    "aria-label",
                    L.ai ? t("publicLink.previewMarkdown") : t("publicLink.previewPage")
                );
                if (L.ai) {
                    [
                        "# " + DOC_TITLE,
                        t("publicLink.agentSharedFrom", {
                            workspace: WORKSPACE,
                            updated: t("publicLink.updated"),
                        }),
                        t("publicLink.docLine"),
                    ].forEach(line => {
                        prev.appendChild(h("div.dh-md", { text: line, title: line }));
                    });
                    return;
                }
                prev.appendChild(
                    h("div.dh-pagehead", null, [
                        svg("file-text"),
                        h("b.d-trunc", { text: FILE }),
                        h("span.d-grow"),
                        L.dl
                            ? h("span.d-chip", {
                                  html:
                                      LSIcon("download", 11) +
                                      "<span>" +
                                      esc(t("publicLink.download")) +
                                      "</span>",
                              })
                            : null,
                        h("span.d-chip", { text: t("publicLink.markdown") }),
                    ])
                );
                prev.appendChild(
                    h("span.d-muted.d-small", {
                        text: t("publicLink.sharedFrom", {
                            workspace: WORKSPACE,
                            date: t("publicLink.updated"),
                        }),
                    })
                );
                prev.appendChild(h("div.d-skel", { style: "width:64%;margin-top:3px" }));
            }
            function sync(): void {
                field.textContent =
                    PUBLIC_URL + (L.n > 1 ? "-" + String(L.n) : "") + (L.ai ? ".md" : "");
                field.setAttribute("tabindex", L.on ? "0" : "-1");
                sec.classList.toggle("is-off", !L.on);
                copyPage.classList.toggle("is-on", L.on && !L.ai);
                copyAi.classList.toggle("is-on", L.on && L.ai);
                [copyPage, copyAi, expiry, download.box].forEach(el => {
                    el.disabled = !L.on;
                });
                power.innerHTML = L.on
                    ? "<span>" + esc(t("publicLink.turnOff")) + "</span>"
                    : LSIcon("link", 13) + "<span>" + esc(t("publicLink.create")) + "</span>";
                paintPrev();
            }
            sync();
            return h(
                "div.dh-dialog",
                { role: "group", "aria-label": t("share.title", { name: FILE }) },
                [
                    dialogHead(
                        "file-text",
                        t("share.title", { name: FILE }),
                        t("publicLink.fileNote", { folder })
                    ),
                    sec,
                ]
            );
        }

        /* ── Step 3: an invite link, and who did what ─────────────────── */
        function inviteView(): HTMLElement {
            const J = st.join;
            const terms = h("p.d-small.dh-terms", { "aria-live": "polite" });
            const explain = h("p.d-muted.d-small", { "aria-live": "polite" });
            function whole(value: string): string {
                const n = parseInt(value, 10);
                return n > 0 ? String(Math.min(n, 9999)) : "";
            }
            function sync(): void {
                const uses = J.uses
                    ? t("invite.usesOf", { used: 0, max: Number(J.uses) })
                    : t("invite.uses", { count: 0 });
                const expiry = J.days
                    ? t("invite.expiresIn", { count: Number(J.days) })
                    : t("invite.neverExpires");
                terms.textContent = t("invite.terms", { uses, expiry });
                explain.textContent = J.approval
                    ? t("invite.approvalNote")
                    : t("invite.openNote", { role: t("roles." + J.role) });
            }
            function field(label: string, control: HTMLElement, wide?: boolean): HTMLElement {
                return h("label.dh-field" + (wide ? ".dh-field--wide" : ""), null, [
                    h("span", { text: label }),
                    control,
                ]);
            }
            function numberInput(
                value: string,
                placeholder: string,
                onchange: (v: string) => void
            ): HTMLInputElement {
                const el = h("input.d-input", {
                    type: "number",
                    min: "1",
                    inputmode: "numeric",
                    placeholder,
                    value,
                }) as HTMLInputElement;
                el.addEventListener("input", () => onchange(whole(el.value)));
                return el;
            }
            const approval = toggle(t("invite.requireApproval"), J.approval, on => {
                J.approval = on;
                sync();
            });
            sync();
            return h("div.dh-invite", null, [
                h("div.d-card", { "data-part": "invite" }, [
                    h("div.d-row", null, [
                        svg("link"),
                        h("div.d-col.d-grow", null, [
                            h("span.d-h", { text: t("invite.title") }),
                            h("span.d-muted.d-small", { text: t("invite.where") }),
                        ]),
                        h("button.d-btn", {
                            type: "button",
                            html: LSIcon("copy", 13) + "<span>" + esc(t("invite.copy")) + "</span>",
                            onclick: () => R.toast(t("invite.copyNote")),
                        }),
                    ]),
                    address(t("invite.title"), JOIN_URL),
                    h("div.dh-fields", null, [
                        field(
                            t("invite.role"),
                            select(
                                t("invite.role"),
                                JOIN_ROLES.map((r): [Role, string] => [r, t("roles." + r)]),
                                J.role,
                                v => {
                                    J.role = v;
                                    sync();
                                }
                            ),
                            true
                        ),
                        field(
                            t("invite.expiresInDays"),
                            numberInput(J.days, t("invite.never"), v => {
                                J.days = v;
                                sync();
                            })
                        ),
                        field(
                            t("invite.maxUses"),
                            numberInput(J.uses, t("invite.unlimited"), v => {
                                J.uses = v;
                                sync();
                            })
                        ),
                    ]),
                    approval.el,
                    explain,
                    terms,
                ]),
                h("div.d-card", { "data-part": "invite" }, [
                    h("div.d-col", null, [
                        h("span.d-h", { text: t("activity.title") }),
                        h("span.d-muted.d-small", { text: t("activity.sub") }),
                    ]),
                    h(
                        "div.d-col",
                        null,
                        ACTIVITY.map(a => {
                            const names = a.names
                                ? a.names.length === 2
                                    ? t("activity.pair", { first: a.names[0], last: a.names[1] })
                                    : a.names[0]
                                : "";
                            return h("div.dh-act", null, [
                                h("span.d-avatar", { text: a.ini }),
                                h(
                                    "p",
                                    null,
                                    rich(
                                        "activity." + a.kind,
                                        { names },
                                        {
                                            actor: h("b", { text: a.actor }),
                                            name: h("i", { text: named(a.name) }),
                                        }
                                    )
                                ),
                                h("span.dh-when", {
                                    text: t("activity.ago." + a.ago, { count: a.n }),
                                }),
                            ]);
                        })
                    ),
                ]),
            ]);
        }

        function paintMain(animate: boolean): void {
            tl.cancel();
            const stage = h("div.dh-stage" + (animate ? ".d-fade" : ""));
            if (st.step === 3) stage.appendChild(inviteView());
            else {
                stage.appendChild(peopleView(st.step !== 0));
                if (st.step !== 0) {
                    stage.appendChild(h("div.dh-scrim"));
                    stage.appendChild(
                        h("div.dh-wrap", null, [st.step === 1 ? shareDialog() : publicDialog()])
                    );
                }
            }
            main.textContent = "";
            main.appendChild(stage);
            D.focus(root, PARTS[st.step]);
            // Once the entrance has played, the finished screen no longer depends on it.
            if (animate) tl.at(450, () => stage.classList.remove("d-fade"));
        }
        function setStep(i: number, o?: StepOptions): void {
            st.step = i;
            frame.body.classList.toggle("dh-body--main", i !== 0);
            if (i === 2) {
                // The step is about a link that is on, whatever was clicked before.
                st.link.on = true;
                st.link.ai = false;
            }
            frame.setTab(i === 3 ? 2 : 0);
            paintRail();
            paintMain(!o?.instant && !opts.reduced);
        }

        frame.body.classList.toggle("dh-body--main", st.step !== 0);
        paintRail();
        paintMain(false);
        return {
            setStep,
            destroy() {
                tl.cancel();
            },
        };
    },
};

export default sample;
