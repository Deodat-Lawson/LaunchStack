/*
 * Models and usage sample: bring a key, name the models people can pick, set
 * a monthly limit per person, read what the workspace used. Steps match the
 * Models and usage journey: 0 keys · 1 names · 2 limits · 3 usage.
 *
 * The providers are the ones the app's API key picker lists, by their own
 * names. The server's default models are never named, and nothing here says a
 * request goes anywhere other than the workspace's own key once one is set.
 *
 * Words come from src/messages/<locale>/samples/models.json through opts.t;
 * numbers are formatted for the page's language.
 */
import { LSIcon } from "./icons";
import { D, R, type Sample, type StepOptions } from "./runtime";

const h = R.h;
const esc = R.esc;

interface Provider {
    id: string;
    /** A brand, as the app shows it; null when the name is in words (catalogue keys.custom). */
    name: string | null;
    icon: string;
    openRouter?: boolean;
    /** The row carries a note (catalogue keys.notes.<id>). */
    note?: boolean;
}
interface Member {
    name: string;
    ini: string;
    used: number;
}
interface Series {
    key: string;
    v: number[];
}
interface Active {
    name: string;
    ini: string;
    asked: number;
    added: number;
    /** AI usage, in thousands of chat-token equivalents. */
    ai: number;
}

D.css(
    "models",
    [
        /* If a host gives the window less height than a screen needs, the screen scrolls inside it */
        ".dl-main{flex:1;min-width:0;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:10px;padding:12px 14px}",
        ".dl-main>*{flex-shrink:0}",
        ".d-root .dl-card{border-radius:var(--r-md)}",
        ".dl-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}",
        /* API keys */
        ".dl-keys{padding:0}",
        ".dl-krow{display:flex;align-items:center;gap:6px 10px;padding:8px 12px;min-width:0}",
        ".dl-kicon{width:26px;height:26px;border-radius:var(--r-sm);background:var(--bg-sunk);color:var(--ink-2);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}",
        ".dl-krow.is-on .dl-kicon{background:var(--ok-soft);color:var(--ok-ink)}",
        ".dl-kmain{flex:1 1 150px;min-width:0;display:flex;flex-direction:column;line-height:1.35}",
        ".dl-kmain b{font-weight:600}",
        ".dl-kstate{display:inline-flex;align-items:center;gap:8px;flex-shrink:0;border-radius:var(--r-sm)}",
        ".dl-key{color:var(--ink-2)}",
        /* Models */
        ".dl-two{display:flex;gap:14px;align-items:flex-start}",
        ".dl-two>.dl-card{flex:1.7 1 0;min-width:0;display:flex;flex-direction:column;gap:8px}",
        ".dl-side{flex:1 1 0;min-width:0;display:flex;flex-direction:column;gap:6px}",
        ".dl-tbox{border:1px solid var(--line);border-radius:var(--r-sm);overflow:auto}",
        ".dl-mtable td{vertical-align:middle}",
        ".dl-mtable tr:last-child td{border-bottom:0}",
        ".dl-mname{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px}",
        ".dl-mname b{font-weight:600}",
        ".dl-mtable .d-input{width:100%;min-width:96px;max-width:170px;padding:4px 7px;font-weight:600}",
        ".dl-dots{font-family:var(--font-mono);font-size:11px;letter-spacing:1.5px;color:var(--ink-3);white-space:nowrap}",
        ".dl-picker{display:flex;flex-direction:column;gap:8px}",
        ".dl-ask{display:flex;align-items:center;gap:8px;padding:6px 6px 6px 10px;border:1px solid var(--line);border-radius:var(--r-md);background:var(--bg-2);color:var(--ink-4);min-width:0}",
        ".dl-pick{display:inline-flex;align-items:center;gap:4px;padding:2px 6px 2px 9px;border-radius:var(--r-full);border:1px solid var(--line);background:var(--panel);color:var(--ink);font-size:11.5px;font-weight:500;max-width:62%;min-width:0}",
        ".dl-menu{display:flex;flex-direction:column;gap:1px;padding:4px;border:1px solid var(--line);border-radius:var(--r-md);background:var(--panel);box-shadow:var(--shadow-2)}",
        ".dl-menu button{display:flex;align-items:center;gap:8px;width:100%;min-width:0;padding:5px 8px;border-radius:var(--r-sm);color:var(--ink)}",
        ".dl-menu button:hover{background:var(--panel-2)}",
        ".dl-menu button svg{visibility:hidden;color:var(--accent)}",
        ".dl-menu button[aria-pressed=true]{background:var(--accent-soft);color:var(--accent-ink);font-weight:500}",
        ".dl-menu button[aria-pressed=true] svg{visibility:visible}",
        ".dl-menu .d-label{padding:6px 8px 2px}",
        /* Limits */
        ".dl-limits{display:flex;flex-direction:column;gap:8px}",
        ".dl-setting{display:flex;gap:6px 16px;align-items:flex-start}",
        ".dl-setting__text{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}",
        ".dl-setting__ctl{display:flex;align-items:center;gap:6px;flex-shrink:0}",
        ".dl-setting__ctl .d-input{width:116px;text-align:right;font-variant-numeric:tabular-nums}",
        ".dl-ltable td{vertical-align:middle}",
        ".dl-ltable tr:last-child td{border-bottom:0}",
        ".dl-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}",
        ".d-table th.dl-num{text-align:right}",
        ".dl-unit{display:none}",
        ".dl-person{display:flex;align-items:center;gap:7px;min-width:0;white-space:nowrap}",
        ".dl-meter{display:flex;align-items:center;gap:8px;min-width:118px}",
        ".dl-meter .d-bar-track{flex:1;min-width:48px;background:var(--accent-soft)}",
        ".dl-meter.is-near .d-bar-track{background:var(--warn-soft)}",
        ".dl-meter.is-near .d-bar-fill{background:var(--warn)}",
        ".dl-meter.is-full .d-bar-track{background:var(--danger-soft)}",
        ".dl-meter.is-full .d-bar-fill{background:var(--danger)}",
        ".dl-pct{min-width:34px;text-align:right;font-size:12px;font-variant-numeric:tabular-nums;color:var(--ink-2);white-space:nowrap}",
        ".dl-flag{display:block;min-width:86px}",
        /* Overview. The three series are tokens; where the browser can mix colours they are stepped
           towards the ink (light) or the page (dark) so neighbours pass the colour-blind and contrast checks. */
        ".dl-usage{display:flex;gap:12px;align-items:stretch}",
        ".dl-chart{--dl-h:136px;--dl-s1:var(--hue-teal);--dl-s2:var(--accent-2);--dl-s3:var(--hue-magenta);flex:1.2 1 0;min-width:0;display:flex;flex-direction:column;gap:6px}",
        "@supports (color:color-mix(in oklab,currentColor,currentColor)){" +
            ".dl-chart{--dl-s1:color-mix(in oklab,var(--hue-teal) 80%,var(--ink));--dl-s3:color-mix(in oklab,var(--hue-magenta) 90%,var(--ink))}" +
            "[data-theme=dark] .dl-chart{--dl-s1:color-mix(in oklab,var(--hue-teal) 88%,var(--bg));--dl-s3:color-mix(in oklab,var(--hue-magenta) 90%,var(--bg))}}",
        ".dl-people{flex:1 1 0;min-width:356px;display:flex;flex-direction:column;gap:6px}",
        ".dl-legend{display:flex;flex-wrap:wrap;gap:2px 10px;font-size:11.5px;color:var(--ink-2)}",
        ".dl-legend span{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}",
        ".dl-sw{width:9px;height:9px;border-radius:2px;flex-shrink:0}",
        ".dl-s1{background:var(--dl-s1)}.dl-s2{background:var(--dl-s2)}.dl-s3{background:var(--dl-s3)}",
        ".dl-plot{display:flex;gap:6px;padding-top:6px}",
        ".dl-yaxis{position:relative;width:30px;flex-shrink:0;font-size:10.5px;color:var(--ink-3);font-variant-numeric:tabular-nums}",
        ".dl-yaxis span{position:absolute;right:0;line-height:1;transform:translateY(50%);white-space:nowrap}",
        ".dl-bars{position:relative;flex:1;min-width:0;display:grid;grid-template-columns:repeat(14,minmax(0,1fr));grid-template-rows:minmax(0,1fr);height:var(--dl-h);border-bottom:1px solid var(--line)}",
        ".dl-grid{position:absolute;left:0;right:0;height:1px;background:var(--line-2);pointer-events:none}",
        ".dl-day{position:relative;display:flex;align-items:flex-end;justify-content:center;border-radius:var(--r-xs) var(--r-xs) 0 0;cursor:default}",
        ".dl-day:focus-visible{outline-offset:-2px}",
        ".dl-day.is-on{background:var(--line-2)}",
        ".dl-stack{display:flex;flex-direction:column-reverse;width:min(18px,62%);pointer-events:none}",
        ".dl-seg{display:block;margin-top:2px}",
        ".dl-seg:last-child{border-radius:4px 4px 0 0}",
        ".dl-day:hover .dl-stack,.dl-day.is-on .dl-stack{filter:brightness(1.14)}",
        ".dl-xaxis{display:grid;grid-template-columns:repeat(14,minmax(0,1fr));margin-left:36px;font-size:10.5px;color:var(--ink-3)}",
        ".dl-xaxis span{display:flex;justify-content:center;white-space:nowrap}",
        ".dl-read{display:flex;flex-wrap:wrap;align-items:center;align-content:flex-start;gap:2px 10px;min-height:38px;padding-top:2px;font-size:11.5px;color:var(--ink-3)}",
        ".dl-read>span{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}",
        ".dl-read b{color:var(--ink);font-weight:600;font-variant-numeric:tabular-nums}",
        ".dl-stroke{width:10px;height:2px;border-radius:1px;flex-shrink:0}",
        ".dl-ptable td,.dl-ptable th{padding:6px 8px}",
        ".dl-ptable th{white-space:normal;line-height:1.25;vertical-align:bottom}",
        ".dl-ptable td{vertical-align:middle}",
        ".dl-ptable tr:last-child td{border-bottom:0}",
        "@container demo (max-width:689px){.dl-win{--d-h:540px}.dl-usage{flex-direction:column}.dl-chart,.dl-people{flex:none;min-width:0}.dl-chart{--dl-h:104px}}",
        "@container demo (max-width:640px){.dl-two{flex-direction:column;align-items:stretch}.dl-two>.dl-card,.dl-side{flex:none}.dl-picker{flex-direction:row;align-items:flex-start}.dl-picker>*{flex:1 1 0;min-width:0}}",
        /* Phone: the limits table becomes one block per person */
        "@container demo (max-width:560px){.dl-main{padding:12px}.dl-krow{flex-wrap:wrap}.dl-setting{flex-direction:column}.dl-flag{min-width:0}.dl-meter{min-width:0}.dl-ptable td,.dl-ptable th{padding:6px}" +
            ".dl-ltable,.dl-ltable tbody{display:block}.dl-ltable thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}" +
            ".dl-ltable tr{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:4px 10px;padding:8px 10px;border-bottom:1px solid var(--line-2)}.dl-ltable tr:last-child{border-bottom:0}" +
            ".dl-ltable td{padding:0;border:0}.dl-ltable .dl-bare{display:none}.dl-ltable .dl-unit{display:inline;color:var(--ink-3)}}",
        "@container demo (max-width:440px){.dl-win{--d-h:590px}.dl-kmain{flex-basis:calc(100% - 36px)}.dl-krow>.d-btn,.dl-kstate{margin-left:36px}.dl-picker{flex-direction:column;align-items:stretch}.dl-picker>*{flex:none}}",
    ].join("")
);

/** The providers the app's API key picker lists; brand names stay as they are. */
const PROVIDERS: Provider[] = [
    { id: "openai", name: "OpenAI", icon: "key-round" },
    { id: "anthropic", name: "Anthropic (Claude)", icon: "key-round", note: true },
    { id: "gemini", name: "Google Gemini", icon: "key-round" },
    { id: "openrouter", name: "OpenRouter", icon: "plug", openRouter: true, note: true },
    { id: "custom", name: null, icon: "server", note: true },
];
/** The last four characters of the sample key, as the app shows a saved key. */
const KEY_END = "xxxx";
/* Used this month, in tokens. */
const MEMBERS: Member[] = [
    { name: "Jamie Davis", ini: "JD", used: 690000 },
    { name: "Dana Whitfield", ini: "DW", used: 1000000 },
    { name: "Ravi Menon", ini: "RM", used: 870000 },
    { name: "Priya Castellan", ini: "PC", used: 240000 },
];
const LIMIT = 1000000;
/* 11 to 24 Nov, thousands of chat-token equivalents a day. Day names are under usage.days. */
const SERIES: Series[] = [
    { key: "s1", v: [142, 168, 151, 38, 22, 176, 203, 212, 188, 164, 41, 30, 195, 128] },
    { key: "s2", v: [36, 22, 48, 6, 0, 64, 28, 40, 96, 30, 4, 0, 52, 24] },
    { key: "s3", v: [12, 16, 10, 2, 0, 14, 22, 18, 20, 12, 2, 2, 16, 8] },
];
const SERIES_NAME: Record<string, string> = { s1: "chat", s2: "embeddings", s3: "search" };
const DAYS = 14;
const MEMBER_COUNT = 6;
const Y_MAX = 320;
const Y_TICKS = [0, 100, 200, 300];
/** Days the x axis names (catalogue usage.axis.a<n>). */
const X_LABELS = [0, 3, 6, 9, 13];
const ACTIVE: Active[] = [
    { name: "Dana Whitfield", ini: "DW", asked: 148, added: 31, ai: 742 },
    { name: "Ravi Menon", ini: "RM", asked: 71, added: 44, ai: 655 },
    { name: "Jamie Davis", ini: "JD", asked: 96, added: 12, ai: 508 },
    { name: "Priya Castellan", ini: "PC", asked: 38, added: 7, ai: 198 },
];
const PARTS = ["keys", "names", "limits", "usage"];
/** The screen each step opens on, in the order the frame lists them. */
const TABS = ["overview", "people", "models", "keys", "spending"];
const STEP_TAB = [3, 2, 4, 0];

let mounts = 0;

const sample: Sample = {
    steps: 4,
    mount: function (root, opts) {
        const t = opts.t;
        const nf = new Intl.NumberFormat(opts.locale);
        const compact = new Intl.NumberFormat(opts.locale, {
            notation: "compact",
            maximumFractionDigits: 1,
        });
        mounts += 1;
        const limitId = "dl-limit-" + String(mounts);
        const st = {
            step: 1,
            conn: "openai",
            name: t("models.nameDefault"),
            pick: "standard",
            limit: LIMIT,
            day: 8,
        };
        const frame = D.frame(root, {
            icon: "chart-column",
            title: t("app.title"),
            tabs: TABS.map(k => t("tabs." + k)),
            active: 2,
        });
        const main = h("div.dl-main");
        frame.win.classList.add("dl-win");
        frame.body.appendChild(main);

        /** Thousands of tokens, as the page's language writes a large number. */
        function thousands(k: number): string {
            return k ? compact.format(k * 1000) : "0";
        }
        function head(title: string, sub: string): HTMLElement {
            return h("div.d-col", null, [
                h("span.d-h", { text: title }),
                h("span.d-muted.d-small", { text: sub }),
            ]);
        }
        /** A sentence with a value in bold: the sentence is formatted with a marker and split on it. */
        function withBold(
            key: string,
            values: Record<string, string>,
            bold: string
        ): (Node | string)[] {
            const parts = t(key, { ...values, value: "\u0001" }).split("\u0001");
            return [parts[0] ?? "", h("b", { text: bold }), parts[1] ?? ""];
        }
        function providerName(p: Provider): string {
            return p.name ?? t("keys.custom");
        }

        /* ── Step 0: API keys ─────────────────────────────────────────── */
        function keysScreen(): HTMLElement[] {
            const list = h(
                "div.d-card.d-list.dl-card.dl-keys",
                { "data-part": "keys" },
                PROVIDERS.map(p => {
                    const on = st.conn === p.id;
                    return h("div.dl-krow" + (on ? ".is-on" : ""), null, [
                        h("span.dl-kicon", { html: LSIcon(on ? "check" : p.icon, 14) }),
                        h("div.dl-kmain", null, [
                            h("b", { text: providerName(p) }),
                            p.note
                                ? h("span.d-muted.d-small", { text: t("keys.notes." + p.id) })
                                : null,
                        ]),
                        on
                            ? h("span.dl-kstate", { tabindex: "-1", "data-conn": p.id }, [
                                  h("span.d-small.dl-key", {
                                      text: t("keys.keyEnding", { last4: KEY_END }),
                                  }),
                                  h("span.d-badge.d-badge--ok", {
                                      html:
                                          LSIcon("check", 11) +
                                          "<span>" +
                                          esc(t("keys.active")) +
                                          "</span>",
                                  }),
                              ])
                            : h("button.d-btn", {
                                  type: "button",
                                  text: p.openRouter
                                      ? t("keys.connectOpenRouter")
                                      : t("keys.useApiKey"),
                                  onclick: function () {
                                      st.conn = p.id;
                                      paint(false);
                                      // Keep the keyboard where the pressed button was.
                                      main.querySelector<HTMLElement>(
                                          '[data-conn="' + p.id + '"]'
                                      )?.focus();
                                      R.toast(
                                          p.openRouter
                                              ? t("keys.openRouterNote")
                                              : t("keys.keyNote")
                                      );
                                  },
                              }),
                    ]);
                })
            );
            return [
                head(t("keys.title"), t("keys.sub")),
                list,
                h("p.d-muted.d-small", { text: t("keys.footnote") }),
            ];
        }

        /* ── Step 1: the names people see ─────────────────────────────── */
        function modelsScreen(): HTMLElement[] {
            const chip = h("span.d-trunc");
            const extra = h("span.d-trunc");
            const buttons: Record<string, HTMLElement> = {};
            function shown(): string {
                return st.name.trim() || t("models.untitled", { n: 1 });
            }
            function sync(): void {
                extra.textContent = shown();
                chip.textContent =
                    st.pick === "standard"
                        ? t("models.standard")
                        : st.pick === "fast"
                          ? t("models.fast")
                          : shown();
                Object.keys(buttons).forEach(k => {
                    buttons[k]?.setAttribute("aria-pressed", st.pick === k ? "true" : "false");
                });
            }
            function option(key: string, label: string | HTMLElement): HTMLElement {
                const b = h(
                    "button",
                    {
                        type: "button",
                        onclick: function () {
                            st.pick = key;
                            sync();
                        },
                    },
                    [h("span", { html: LSIcon("check", 12) }), label]
                );
                buttons[key] = b;
                return b;
            }
            function fixedRow(name: string, line: string, dots: string): HTMLElement {
                return h("tr", null, [
                    h("td", null, [
                        h("div.dl-mname", null, [
                            h("b", { text: name }),
                            h("span.d-badge", { text: t("models.always") }),
                        ]),
                        h("div.d-muted.d-small", { text: line }),
                    ]),
                    h("td", null, [
                        h("span.dl-dots", {
                            role: "img",
                            "aria-label": t("models.hidden"),
                            title: t("models.hidden"),
                            text: dots,
                        }),
                    ]),
                ]);
            }
            const input = h("input.d-input", {
                type: "text",
                maxlength: "24",
                placeholder: t("models.namePlaceholder"),
                "aria-label": t("models.name"),
                autocomplete: "off",
                spellcheck: "false",
                oninput: function (e: Event) {
                    st.name = (e.target as HTMLInputElement).value;
                    sync();
                },
            }) as HTMLInputElement;
            input.value = st.name;
            const table = h("table.d-table.dl-mtable", null, [
                h("thead", null, [
                    h("tr", null, [
                        h("th", { text: t("models.name") }),
                        h("th", { text: t("models.model") }),
                    ]),
                ]),
                h("tbody", null, [
                    fixedRow(t("models.standard"), t("models.ownMain"), "••••••••••"),
                    fixedRow(t("models.fast"), t("models.ownFast"), "••••••••"),
                    h("tr", null, [
                        h("td", null, [input]),
                        h("td", null, [
                            h("span.dl-dots", {
                                role: "img",
                                "aria-label": t("models.hidden"),
                                title: t("models.hidden"),
                                text: "••••••••••••",
                            }),
                        ]),
                    ]),
                ]),
            ]);
            const out = [
                head(t("models.title"), t("models.sub")),
                h("div.dl-two", null, [
                    h("div.d-card.dl-card", { "data-part": "names" }, [
                        h("span.d-h", { text: t("models.menuTitle") }),
                        h("div.dl-tbox", null, [table]),
                        h("p.d-muted.d-small", { text: t("models.note") }),
                    ]),
                    h("div.dl-side", null, [
                        h("span.d-label", { text: t("models.picker") }),
                        h("div.d-card.dl-card.dl-picker", { "aria-live": "polite" }, [
                            h("div.dl-ask", null, [
                                h("span.d-trunc.d-grow", { text: t("models.ask") }),
                                h("span.dl-pick", null, [
                                    chip,
                                    h("span", { html: LSIcon("chevron-down", 12) }),
                                ]),
                            ]),
                            h(
                                "div.dl-menu",
                                { role: "group", "aria-label": t("models.menuAria") },
                                [
                                    option("standard", t("models.standard")),
                                    option("fast", t("models.fast")),
                                    h("span.d-label", { text: t("models.fromWorkspace") }),
                                    option("extra", extra),
                                ]
                            ),
                        ]),
                    ]),
                ]),
            ];
            sync();
            return out;
        }

        /* ── Step 2: a monthly limit for each person ──────────────────── */
        function limitsScreen(): HTMLElement[] {
            const summary = h("p.d-small.d-muted", { "aria-live": "polite" });
            const rows = MEMBERS.map(m => {
                const fill = h("div.d-bar-fill");
                const track = h(
                    "div.d-bar-track",
                    { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100" },
                    [fill]
                );
                const pct = h("span.dl-pct");
                const flag = h("span.dl-flag");
                const meter = h("div.dl-meter", null, [track, pct]);
                return {
                    m,
                    fill,
                    track,
                    pct,
                    flag,
                    meter,
                    tr: h("tr", { role: "row" }, [
                        h("td", { role: "cell" }, [
                            h("div.dl-person", null, [
                                h("span.d-avatar", { text: m.ini }),
                                h("span", { text: m.name }),
                            ]),
                        ]),
                        h("td.dl-num", { role: "cell" }, [
                            h("span.dl-bare", { text: nf.format(m.used) }),
                            h("span.dl-unit", {
                                text: t("limits.exactTokens", { value: nf.format(m.used) }),
                            }),
                        ]),
                        h("td", { role: "cell" }, [meter]),
                        h("td", { role: "cell" }, [flag]),
                    ]),
                };
            });
            function sync(): void {
                let atLimit = 0;
                rows.forEach(r => {
                    const share = st.limit
                        ? Math.min(100, Math.round((r.m.used / st.limit) * 100))
                        : 0;
                    const isFull = !!st.limit && r.m.used >= st.limit;
                    if (isFull) atLimit += 1;
                    r.fill.style.width = String(share) + "%";
                    r.meter.className =
                        "dl-meter" + (isFull ? " is-full" : share >= 80 ? " is-near" : "");
                    r.pct.textContent = st.limit
                        ? t("limits.percent", { percent: share })
                        : t("limits.noLimit");
                    r.track.setAttribute("aria-valuenow", String(share));
                    r.track.setAttribute(
                        "aria-label",
                        st.limit
                            ? t("limits.progressLabel", { name: r.m.name, percent: share })
                            : t("limits.noLimitLabel", { name: r.m.name })
                    );
                    r.flag.textContent = "";
                    if (isFull)
                        r.flag.appendChild(
                            h("span.d-badge.d-badge--danger", {
                                html:
                                    LSIcon("circle-alert", 11) +
                                    "<span>" +
                                    esc(t("limits.atLimit")) +
                                    "</span>",
                            })
                        );
                });
                summary.textContent = !st.limit
                    ? t("limits.summaryNone")
                    : atLimit === 0
                      ? t("limits.summaryClear")
                      : t("limits.summary", { count: atLimit, total: rows.length });
            }
            const input = h("input.d-input", {
                id: limitId,
                type: "number",
                min: "0",
                step: "50000",
                inputmode: "numeric",
                oninput: function (e: Event) {
                    const n = parseInt((e.target as HTMLInputElement).value, 10);
                    st.limit = n > 0 ? Math.min(n, 99999999) : 0;
                    sync();
                },
            }) as HTMLInputElement;
            input.value = String(st.limit);
            sync();
            return [
                head(t("limits.title"), t("limits.period")),
                h("div.d-card.dl-card.dl-limits", { "data-part": "limits" }, [
                    h("div.dl-setting", null, [
                        h("div.dl-setting__text", null, [
                            h("label.d-h", { for: limitId, text: t("limits.label") }),
                            h("span.d-muted.d-small", { text: t("limits.hint") }),
                        ]),
                        h("div.dl-setting__ctl", null, [
                            input,
                            h("span.d-muted.d-small", { text: t("limits.unit") }),
                        ]),
                    ]),
                    h("div.dl-tbox", null, [
                        h("table.d-table.dl-ltable", { role: "table" }, [
                            h("thead", { role: "rowgroup" }, [
                                h("tr", { role: "row" }, [
                                    h("th", { role: "columnheader", text: t("limits.person") }),
                                    h("th.dl-num", {
                                        role: "columnheader",
                                        text: t("limits.used"),
                                    }),
                                    h("th", { role: "columnheader", text: t("limits.progress") }),
                                    h("th", { role: "columnheader" }, [
                                        h("span.dl-sr", { text: t("limits.state") }),
                                    ]),
                                ]),
                            ]),
                            h(
                                "tbody",
                                { role: "rowgroup" },
                                rows.map(r => r.tr)
                            ),
                        ]),
                    ]),
                    summary,
                ]),
            ];
        }

        /* ── Step 3: what the workspace used ──────────────────────────── */
        function usageScreen(): HTMLElement[] {
            const read = h("div.dl-read", { "aria-hidden": "true" }); // each bar already speaks these numbers
            const days: HTMLElement[] = [];
            function value(s: Series, i: number): number {
                return s.v[i] ?? 0;
            }
            function total(i: number): number {
                return SERIES.reduce((sum, s) => sum + value(s, i), 0);
            }
            function seriesName(s: Series): string {
                return t("usage." + (SERIES_NAME[s.key] ?? "chat"));
            }
            function dayName(i: number): string {
                return t("usage.days.d" + String(i));
            }
            function show(i: number): void {
                st.day = i;
                days.forEach((el, j) => el.classList.toggle("is-on", i === j));
                read.textContent = "";
                read.appendChild(h("span", null, [h("b", { text: dayName(i) })]));
                SERIES.forEach(s => {
                    read.appendChild(
                        h("span", null, [
                            h("i.dl-stroke.dl-" + s.key),
                            ...withBold(
                                "usage.item",
                                { label: seriesName(s) },
                                thousands(value(s, i))
                            ),
                        ])
                    );
                });
                read.appendChild(
                    h("span", null, withBold("usage.totalItem", {}, thousands(total(i))))
                );
            }
            const bars = h(
                "div.dl-bars",
                null,
                Y_TICKS.slice(1).map(tick =>
                    h("i.dl-grid", { style: "bottom:" + String((tick / Y_MAX) * 100) + "%" })
                )
            );
            for (let i = 0; i < DAYS; i++) {
                const stack = h("span.dl-stack");
                SERIES.forEach(s => {
                    const v = value(s, i);
                    if (!v) return; // a part at zero draws nothing
                    stack.appendChild(
                        h("i.dl-seg.dl-" + s.key, {
                            style:
                                "height:max(2px,calc(var(--dl-h)*" +
                                (v / Y_MAX).toFixed(4) +
                                " - 2px))",
                        })
                    );
                });
                const [s1, s2, s3] = SERIES;
                const day = h(
                    "button.dl-day",
                    {
                        type: "button",
                        "aria-label": t("usage.dayAria", {
                            day: dayName(i),
                            chat: thousands(s1 ? value(s1, i) : 0),
                            embeddings: thousands(s2 ? value(s2, i) : 0),
                            search: thousands(s3 ? value(s3, i) : 0),
                            total: thousands(total(i)),
                        }),
                        onpointerenter: function () {
                            show(i);
                        },
                        onfocus: function () {
                            show(i);
                        },
                        onclick: function () {
                            show(i);
                        },
                    },
                    [stack]
                );
                days.push(day);
                bars.appendChild(day);
            }
            /* The same numbers as a table, for screen readers. */
            const srTable = h("div.dl-sr", null, [
                h("table", null, [
                    h("caption", { text: t("usage.caption") }),
                    h("thead", null, [
                        h("tr", null, [
                            h("th", { text: t("usage.day") }),
                            ...SERIES.map(s => h("th", { text: seriesName(s) })),
                        ]),
                    ]),
                    h(
                        "tbody",
                        null,
                        Array.from({ length: DAYS }, (_, i) =>
                            h("tr", null, [
                                h("th", { text: dayName(i) }),
                                ...SERIES.map(s => h("td", { text: thousands(value(s, i)) })),
                            ])
                        )
                    ),
                ]),
            ]);
            show(st.day);
            return [
                head(
                    t("usage.title"),
                    t("usage.sub", { members: MEMBER_COUNT, range: t("usage.range") })
                ),
                h("div.dl-usage", { "data-part": "usage" }, [
                    h("div.d-card.dl-card.dl-chart", null, [
                        h("div.d-row", null, [
                            h("span.d-h", { text: t("usage.daily") }),
                            h("span.d-grow"),
                            h(
                                "div.dl-legend",
                                null,
                                SERIES.map(s =>
                                    h("span", null, [h("i.dl-sw.dl-" + s.key), seriesName(s)])
                                )
                            ),
                        ]),
                        h("span.d-muted.d-small", { text: t("usage.unit") }),
                        h(
                            "div.dl-plot",
                            {
                                role: "group",
                                "aria-label": t("usage.plotAria", { range: t("usage.range") }),
                            },
                            [
                                h(
                                    "div.dl-yaxis",
                                    { "aria-hidden": "true" },
                                    Y_TICKS.map(tick =>
                                        h("span", {
                                            style: "bottom:" + String((tick / Y_MAX) * 100) + "%",
                                            text: thousands(tick),
                                        })
                                    )
                                ),
                                bars,
                            ]
                        ),
                        h(
                            "div.dl-xaxis",
                            { "aria-hidden": "true" },
                            Array.from({ length: DAYS }, (_, i) =>
                                h("span", {
                                    text: X_LABELS.includes(i) ? t("usage.axis.a" + String(i)) : "",
                                })
                            )
                        ),
                        read,
                        srTable,
                    ]),
                    h("div.d-card.dl-card.dl-people", null, [
                        h("span.d-h", { text: t("usage.topPeople") }),
                        h("div.dl-tbox", null, [
                            h("table.d-table.dl-ptable", null, [
                                h("thead", null, [
                                    h("tr", null, [
                                        h("th", { text: t("usage.person") }),
                                        h("th.dl-num", { text: t("usage.questions") }),
                                        h("th.dl-num", { text: t("usage.files") }),
                                        h("th.dl-num", { text: t("usage.ai") }),
                                    ]),
                                ]),
                                h(
                                    "tbody",
                                    null,
                                    ACTIVE.map(p =>
                                        h("tr", null, [
                                            h("td", null, [
                                                h("div.dl-person", null, [
                                                    h("span.d-avatar", { text: p.ini }),
                                                    h("span", { text: p.name }),
                                                ]),
                                            ]),
                                            h("td.dl-num", { text: nf.format(p.asked) }),
                                            h("td.dl-num", { text: nf.format(p.added) }),
                                            h("td.dl-num", { text: thousands(p.ai) }),
                                        ])
                                    )
                                ),
                            ]),
                        ]),
                    ]),
                ]),
            ];
        }

        const SCREENS = [keysScreen, modelsScreen, limitsScreen, usageScreen];
        function paint(animate: boolean): void {
            const screen = SCREENS[st.step] ?? keysScreen;
            const kids = screen();
            main.textContent = "";
            main.classList.toggle("d-fade", animate);
            kids.forEach(k => main.appendChild(k));
            frame.setTab(STEP_TAB[st.step] ?? 0);
            D.focus(root, PARTS[st.step]);
        }
        function setStep(i: number, o?: StepOptions): void {
            const animate = !o?.instant && !opts.reduced && i !== st.step;
            st.step = i;
            // Each step opens on the look it is about, whatever was typed before.
            if (i === 1 && !st.name.trim()) st.name = t("models.nameDefault");
            if (i === 2) st.limit = LIMIT;
            if (i === 3) st.day = 8;
            if (animate) {
                // Restart the one-shot fade for the new screen.
                main.classList.remove("d-fade");
                main.getBoundingClientRect();
            }
            paint(animate);
        }

        paint(false);
        return {
            setStep: setStep,
            destroy: function () {
                main.classList.remove("d-fade");
            },
        };
    },
};

export default sample;
