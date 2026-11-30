/*
 * Meetings sample: pick a workflow, set the objective, choose the room, run it
 * and step in, read the minutes.
 * Steps match the Meetings journey: 0 workflow · 1 objective · 2 room · 3 floor · 4 minutes.
 *
 * Words come from src/messages/<locale>/samples/meetings.json through opts.t.
 * The agents' names stay here; their roles and everything they say are in the
 * catalogue.
 *
 * The minutes are not written by hand. The app pulls decisions and action
 * items out of the transcript with fixed rules and picks key points by a
 * score (packages/collab/src/minutes.ts), so every line in them is a sentence
 * somebody said. For the scripted turns this file records what those rules
 * find in the English sentences, so the Chinese sample shows the same lines,
 * translated. What a visitor types goes through the app's own rules.
 */
import { LSIcon } from "./icons";
import { D, R, type Sample, type StepOptions } from "./runtime";

const h = R.h;

D.css(
    "meetings",
    [
        /* The body is 500px tall unless the host gives the window another height; the columns fill it and scroll inside. */
        ".dg-wrap{flex:1 1 500px}",
        ".dg-flows,.dg-cols,.dg-main,.dg-right{min-height:0}",
        ".dg-cols{flex:1;min-width:0;display:flex}",
        /* left: workflows */
        ".dg-flows{width:190px;display:flex;flex-direction:column;gap:6px;padding:10px 8px;overflow:auto}",
        ".dg-list{display:flex;flex-direction:column;gap:1px;padding:4px}",
        ".dg-flow{display:flex;align-items:center;width:100%;padding:4px 7px;border-radius:var(--r-sm);color:var(--ink-2);font-size:12.5px;min-width:0}",
        ".dg-flow:hover{background:var(--panel)}",
        ".dg-flow[aria-pressed=true]{background:var(--accent-soft);color:var(--accent-ink);font-weight:500}",
        ".dg-about{display:flex;flex-direction:column;gap:5px;padding:3px 7px 8px;font-size:11.5px;line-height:1.4;color:var(--ink-3)}",
        ".dg-phases{display:flex;flex-direction:column;gap:1px;counter-reset:dgp}",
        ".dg-phases li{display:flex;gap:6px;align-items:baseline}",
        ".dg-phases li::before{counter-increment:dgp;content:counter(dgp);width:8px;flex-shrink:0;font-family:var(--font-mono);font-size:10px;color:var(--ink-4)}",
        ".dg-phases li.dg-now{color:var(--accent-ink);font-weight:600}",
        /* centre: the form, then the channel */
        ".dg-main{flex:1;min-width:0;display:flex;flex-direction:column}",
        ".dg-pane{flex:1;min-height:0;display:flex;flex-direction:column;overflow:auto}",
        /* The site's base hides [hidden] without !important, so a class that sets display would show it. */
        ".dg-pane[hidden],.dg-composer[hidden]{display:none}",
        ".dg-form{display:flex;flex-direction:column;gap:8px;margin:10px;padding:10px 14px 12px;border:1px solid var(--line);background:var(--panel)}",
        ".d-root .dg-form{border-radius:var(--r-md)}",
        ".dg-field{display:flex;flex-direction:column;gap:3px}",
        ".dg-field label{font-size:12px;font-weight:500;color:var(--ink-2)}",
        ".dg-field textarea{resize:none;line-height:1.45}",
        ".dg-head{display:flex;flex-direction:column;gap:3px;padding:10px 14px 0}",
        ".dg-title{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}",
        ".dg-title b{font-size:14px;font-weight:600}",
        ".dg-tag{display:inline-flex;align-items:center;gap:4px;padding:0 6px;border:1px solid var(--line);border-radius:var(--r-xs);font-size:10.5px;color:var(--ink-3);white-space:nowrap}",
        ".dg-tag--now{border-color:transparent;background:var(--accent-soft);color:var(--accent-ink);font-weight:600}",
        ".dg-controls{display:flex;flex-wrap:wrap;gap:5px;margin:8px 10px 0;padding:4px}",
        ".dg-controls .d-btn{padding:4px 9px}",
        ".dg-channel{flex:1 1 0px;min-height:120px;overflow:auto;margin:8px 10px 10px;padding:2px 6px;border:1px solid var(--line-2);background:var(--panel)}",
        ".d-root .dg-channel{border-radius:var(--r-md)}",
        ".dg-msg{display:flex;gap:9px;padding:7px 2px}",
        ".dg-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}",
        ".dg-body p{color:var(--ink);overflow-wrap:anywhere}",
        ".dg-av{width:26px;height:26px;font-size:10px}",
        ".dg-t0{background:var(--accent-soft);color:var(--accent-ink)}",
        ".dg-t1{background:var(--ok-soft);color:var(--ok-ink)}",
        ".dg-t2{background:var(--warn-soft);color:var(--warn-ink)}",
        ".dg-t3{background:var(--info-soft);color:var(--info-ink)}",
        ".dg-t4{background:var(--danger-soft);color:var(--danger-ink)}",
        ".dg-ty{background:var(--bg-sunk);color:var(--ink);box-shadow:inset 0 0 0 1px var(--line)}",
        ".dg-phase{display:flex;align-items:center;gap:8px;margin:5px 0 1px;font-size:10.5px;font-weight:600;color:var(--accent-ink)}",
        ".dg-phase::before,.dg-phase::after{content:'';flex:1;height:1px;background:var(--line-2)}",
        ".dg-phase span{display:inline-flex;align-items:center;gap:5px;padding:1px 9px;border-radius:var(--r-full);background:var(--accent-soft)}",
        ".dg-note{padding:10px 4px;color:var(--ink-3)}",
        ".dg-composer{display:flex;flex-direction:column;gap:4px;margin:0 10px 10px}",
        ".dg-composer form{display:flex;gap:6px}",
        /* right: the room, then the minutes */
        ".dg-right{width:300px;flex-shrink:0;display:flex;flex-direction:column;gap:2px;padding:6px 8px;border-left:1px solid var(--line);background:var(--bg-2);overflow:auto}",
        ".dg-room,.dg-minutes{display:flex;flex-direction:column;gap:5px;padding:6px 8px}",
        ".dg-seat{display:flex;align-items:center;gap:8px;min-width:0}",
        ".dg-faces{display:flex;align-items:center;gap:5px}",
        ".dg-headfaces{display:none;padding:2px 0 1px}",
        ".dg-faces .dg-next{box-shadow:0 0 0 2px var(--bg-2),0 0 0 3.5px var(--accent)}",
        ".dg-seg{display:flex}",
        ".dg-seg button{flex:1;text-align:center;white-space:nowrap;padding:3px 4px}",
        ".dg-two{display:grid;grid-template-columns:1fr 1fr;gap:8px}",
        ".dg-minutes{flex:1;gap:5px}",
        ".dg-sec{display:flex;flex-direction:column;gap:3px}",
        ".dg-mi{font-size:12px;line-height:1.375;color:var(--ink-2)}",
        ".dg-who{display:inline-block;margin-right:6px;padding:0 6px;border-radius:var(--r-full);font-size:10.5px;font-weight:600;line-height:1.5}",
        ".dg-foot{margin-top:auto;padding-top:5px;border-top:1px solid var(--line);font-size:11px;line-height:1.5;color:var(--ink-3)}",
        /* medium and narrow: the workflows become a strip of chips across the top, and the faces move into the channel header */
        "@container demo (max-width:800px){.dg-wrap{flex-direction:column;flex-basis:auto}.dg-flows{width:auto;flex-shrink:0;gap:5px;padding:8px 10px;border-right:0;border-bottom:1px solid var(--line);overflow:visible}.dg-flows>.d-muted{display:none}.dg-list{flex-direction:row;flex-wrap:wrap;gap:4px;padding:2px}.dg-flow{width:auto;padding:1px 9px;border:1px solid var(--line);border-radius:var(--r-full);background:var(--panel);font-size:11.5px}.dg-flow[aria-pressed=true]{border-color:transparent}.dg-about{order:9;flex:1 1 100%;padding:2px 2px 0}.dg-phases{display:none}.dg-room--live{display:none}.dg-headfaces{display:flex}}",
        "@container demo (min-width:561px) and (max-width:800px){.dg-cols{flex:1 1 440px}.dg-right--setup .dg-minutes{display:none}}",
        "@container demo (min-width:561px) and (max-width:640px){.dg-form>p{display:none}}",
        "@container demo (max-width:560px){.dg-cols{flex:none;flex-direction:column}.dg-channel{flex:1 1 300px;min-height:300px}.dg-main{flex:none;min-height:508px}.dg-right{width:auto;min-height:520px;border-left:0;border-top:1px solid var(--line)}}",
    ].join("")
);

/* The app's workflows (apps/web/src/lib/agents/meeting-workflows.ts): words in flows.<id>. */
interface Flow {
    id: string;
    phases: string[];
}
const FLOWS: Flow[] = [
    { id: "daciDecision", phases: ["frame", "contribute", "challenge", "recommend"] },
    {
        id: "sixThinkingHats",
        phases: ["blueOpen", "white", "red", "yellow", "black", "green", "blueClose"],
    },
    {
        id: "lightningDecisionJam",
        phases: ["working", "problems", "prioritise", "solutions", "decide"],
    },
    { id: "premortem", phases: ["brief", "imagine", "rank", "mitigate"] },
    { id: "prfaqReview", phases: ["pr", "customer", "hardFaq", "verdict"] },
    { id: "pitchReview", phases: ["purpose", "solution", "market", "model", "questions"] },
    { id: "retrospective4ls", phases: ["loved", "loathed", "longed", "learned", "actions"] },
    { id: "openDiscussion", phases: [] },
];
const PREMORTEM = 3;
const PRE = FLOWS[PREMORTEM] ?? { id: "premortem", phases: [] };

/* The seats: starter agents (apps/web/src/lib/agents/starter-agents.ts). Roles in seats.<k>. */
interface Who {
    k: string;
    /** The name shown, as it is (an agent's name), or null for the person at the keyboard. */
    n: string | null;
    tint: string;
}
const SEATS: Who[] = [
    { k: "ada", n: "Ada", tint: "dg-t0" },
    { k: "ravi", n: "Ravi", tint: "dg-t1" },
    { k: "dana", n: "Dana", tint: "dg-t2" },
    { k: "kai", n: "Kai", tint: "dg-t3" },
    { k: "vera", n: "Vera", tint: "dg-t4" },
];
const YOU: Who = { k: "you", n: null, tint: "dg-ty" };
const POLICIES = ["roundRobin", "moderated", "reactive"];
type Status = "scheduled" | "live" | "human" | "ended";
const STATUS_CLASS: Record<Status, string> = {
    scheduled: "",
    live: ".d-badge--ok",
    human: ".d-badge--warn",
    ended: "",
};

/*
 * The Pre-mortem, as it was said: s = seat, p = phase; the words are turns.t<n>,
 * two sentences each in both languages. `len` and `scores` are the English
 * turn's length and each sentence's score by minutes.ts's scoreSentence, and
 * `marks` what its rules find in each sentence (a decision, or an action item
 * and whose it is: the seat named, else whoever said it).
 */
type Mark = { kind: "decision" } | { kind: "action"; owner?: number } | null;
interface Turn {
    s: number;
    p: number;
    len: number;
    scores: number[];
    marks?: Mark[];
}
const DECIDED: Mark = { kind: "decision" };
const MINE: Mark = { kind: "action" };
const TURNS: Turn[] = [
    { s: 0, p: 0, len: 102, scores: [2.925, 1.1] },
    { s: 2, p: 1, len: 103, scores: [1.075, 3.475] },
    { s: 3, p: 1, len: 80, scores: [1.025, 0.95] },
    { s: 1, p: 1, len: 131, scores: [1.375, 1.875] },
    { s: 4, p: 1, len: 108, scores: [1.65, 1.025] },
    { s: 0, p: 2, len: 112, scores: [1.8, 0.975] },
    { s: 2, p: 3, len: 87, scores: [2.45, 0.7], marks: [DECIDED, MINE] },
    { s: 1, p: 3, len: 117, scores: [1.85, 2.05], marks: [MINE, null] },
    { s: 0, p: 3, len: 102, scores: [3.05, 0.975], marks: [DECIDED, { kind: "action", owner: 3 }] },
];
const PARTS = ["workflow", "objective", "room", "floor", "minutes"];

/* ── Minutes by rule, never by a model: packages/collab/src/minutes.ts ── */
const DECISION_CUES = [
    "we'll go with",
    "we will go with",
    "decision:",
    "decided:",
    "we're going with",
    "we are going with",
    "let's ship",
    "lets ship",
    "agreed:",
    "we agree",
    "final call",
    "locking in",
    "we'll proceed with",
    "recommendation for the approver",
    "we recommend",
    "recommended option",
];
const LEADING_DECISION_CUES = ["option:", "recommendation:"];
const ACTION_CUES = [
    "action item",
    "i'll take",
    "i will take",
    "i'll own",
    "i will own",
    "will own",
    "takes point on",
    "todo:",
    "to do:",
    "next step:",
    "follow up:",
    "follow-up:",
    "by friday",
    "by monday",
    "by end of week",
    "owner:",
    " owns ",
];
function lower(s: string): string {
    return s.toLowerCase().replace(/[‘’]/g, "'");
}
function isDecision(s: string): boolean {
    const low = lower(s);
    const lead = low.replace(/^[\s\-*_>#\d.)]+/, "");
    return (
        DECISION_CUES.some(c => low.includes(c)) ||
        LEADING_DECISION_CUES.some(c => lead.startsWith(c))
    );
}
function isAction(s: string): boolean {
    const low = lower(s);
    return ACTION_CUES.some(c => low.includes(c));
}
/** Sentences, in either language. */
function sentences(text: string): string[] {
    return (text.match(/[^.!?。！？\n]+[.!?。！？]*/g) ?? []).map(s => s.trim()).filter(Boolean);
}
/** Numbers, comparatives and length are cheap proxies for substance. */
function score(s: string): number {
    return (
        Math.min(s.length / 40, 4) +
        (s.match(/\d/g) ?? []).length * 0.5 +
        (/\b(because|instead|versus|vs|trade[- ]?off|risk|cost|deadline|blocked)\b/i.test(s)
            ? 3
            : 0)
    );
}

type Entry = { t: number } | { you: string };
interface Item {
    text: string;
    who: Who;
}
let seq = 0;

const sample: Sample = {
    steps: 5,
    mount: function (root, opts) {
        const t = opts.t;
        const uid = "dg" + String(++seq);
        // view: "setup" (the New meeting form) or "live" (the channel).
        const st: {
            flow: number;
            view: "setup" | "live";
            status: Status;
            log: Entry[];
            fresh: number;
            compose: boolean;
            policy: number;
            chair: number;
            limit: number;
            step: number;
        } = {
            flow: PREMORTEM,
            view: "live",
            status: "live",
            log: [],
            fresh: -1,
            compose: false,
            policy: 1,
            chair: 0,
            limit: 10,
            step: 3,
        };
        const tl = D.timeline();
        const frame = D.frame(root, { icon: "users", title: t("app.title") });

        function name(p: Who): string {
            return p.n ?? t("you");
        }
        function role(p: Who): string {
            return p.n == null ? t("human") : t("seats." + p.k);
        }
        function flowTitle(f: Flow): string {
            return t("flows." + f.id + ".title");
        }
        function phaseTitle(f: Flow, i: number): string {
            return t("flows." + f.id + ".phases." + (f.phases[i] ?? ""));
        }
        function turnText(i: number): string {
            return t("turns.t" + String(i));
        }
        function seatOf(turn: Turn): Who {
            return SEATS[turn.s] ?? YOU;
        }
        function turnsTaken(): number {
            return st.log.filter(m => "t" in m).length;
        }
        function turnsLeft(): number {
            return Math.min(TURNS.length, st.limit) - turnsTaken();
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
        function face(p: Who, cls?: string): HTMLElement {
            return h("span.d-avatar." + p.tint + (cls ?? ""), {
                text: name(p).slice(0, 2).toUpperCase(),
                title: t("room.face", { name: name(p), role: role(p) }),
            });
        }

        /** The minutes of what has been said so far. */
        function minutes(log: Entry[]): {
            decisions: Item[];
            actions: Item[];
            points: Item[];
            turns: number;
            humans: number;
        } {
            const out = {
                decisions: [] as Item[],
                actions: [] as Item[],
                points: [] as Item[],
                turns: 0,
                humans: 0,
            };
            const longest = new Map<
                string,
                { who: Who; len: number; lines: string[]; scores: number[] }
            >();
            log.forEach(m => {
                const turn = "t" in m ? TURNS[m.t] : undefined;
                const who = turn ? seatOf(turn) : YOU;
                const text = "t" in m ? turnText(m.t) : m.you;
                const lines = sentences(text);
                if (turn) {
                    out.turns++;
                    lines.forEach((s, j) => {
                        const mark = turn.marks?.[j];
                        if (mark?.kind === "decision") out.decisions.push({ text: s, who });
                        else if (mark?.kind === "action")
                            out.actions.push({
                                text: s,
                                who: mark.owner == null ? who : (SEATS[mark.owner] ?? who),
                            });
                    });
                } else {
                    out.humans++;
                    lines.forEach(s => {
                        if (isDecision(s)) out.decisions.push({ text: s, who });
                        else if (isAction(s)) {
                            // The owner is whoever the sentence names, else whoever wrote it.
                            const named = SEATS.find(p =>
                                new RegExp("\\b" + (p.n ?? "") + "\\b", "i").test(s)
                            );
                            out.actions.push({ text: s, who: named ?? who });
                        }
                    });
                }
                const len = turn ? turn.len : text.length;
                const had = longest.get(who.k);
                if (!had || len > had.len)
                    longest.set(who.k, {
                        who,
                        len,
                        lines,
                        scores: turn ? turn.scores : lines.map(score),
                    });
            });
            // One line a speaker: the highest-scoring sentence of their longest turn. The sample keeps the top three.
            const best = [...longest.values()].map((l, at) => {
                let pick = 0;
                l.scores.forEach((sc, j) => {
                    if (sc > (l.scores[pick] ?? 0)) pick = j;
                });
                return {
                    text: l.lines[pick] ?? l.lines.join(" "),
                    who: l.who,
                    at,
                    score: l.scores[pick] ?? 0,
                };
            });
            out.points = best
                .slice()
                .sort((a, b) => b.score - a.score)
                .slice(0, 3)
                .sort((a, b) => a.at - b.at)
                .map(b => ({ text: b.text, who: b.who }));
            return out;
        }

        /* ── Left: start from a workflow ── */
        const flows = h("div.dg-list", {
            "data-part": "workflow",
            role: "group",
            "aria-label": t("flows.label"),
        });
        const side = h("div.d-side.dg-flows", null, [
            h("span.d-label", { text: t("flows.label"), style: "padding:0 7px" }),
            flows,
            h("span.d-muted.d-small", { text: t("flows.hint"), style: "padding:0 7px" }),
        ]);

        /* ── Centre: the New meeting form ── */
        const title = h("input.d-input", {
            type: "text",
            id: uid + "-title",
            placeholder: t("defaults.title"),
        }) as HTMLInputElement;
        const objective = h("input.d-input", {
            type: "text",
            id: uid + "-obj",
            placeholder: t("defaults.objective"),
        }) as HTMLInputElement;
        const agenda = h("textarea.d-input", {
            id: uid + "-agenda",
            rows: "3",
        }) as HTMLTextAreaElement;
        const flowTag = h("span.dg-tag");
        const form = h("div.dg-pane", null, [
            h("div.dg-form", { "data-part": "objective" }, [
                h("div.d-row", null, [h("span.d-h.d-grow", { text: t("form.title") }), flowTag]),
                h("p.d-muted.d-small", { text: t("form.description") }),
                h("div.dg-field", null, [
                    h("label", { for: uid + "-title", text: t("form.titleLabel") }),
                    title,
                    h("span.d-muted.d-small", { text: t("form.titleHint") }),
                ]),
                h("div.dg-field", null, [
                    h("label", { for: uid + "-obj", text: t("form.objective") }),
                    objective,
                    h("span.d-muted.d-small", { text: t("form.objectiveHint") }),
                ]),
                h("div.dg-field", null, [
                    h("label", { for: uid + "-agenda", text: t("form.agenda") }),
                    agenda,
                    h("span.d-muted.d-small", { text: t("form.agendaHint") }),
                ]),
                h("div.d-row", { style: "justify-content:flex-end" }, [
                    h("button.d-btn.d-btn--primary", {
                        type: "button",
                        html: LSIcon("play", 13) + "<span>" + R.esc(t("form.start")) + "</span>",
                        onclick: start,
                    }),
                ]),
            ]),
        ]);

        /* ── Centre: the meeting ── */
        const head = h("div.dg-head");
        const controls = h("div.dg-controls", {
            "data-part": "floor",
            role: "group",
            "aria-label": t("channel.controls"),
        });
        const channel = h("div.dg-channel", {
            "data-part": "floor",
            role: "log",
            "aria-live": "polite",
            "aria-label": t("channel.transcript"),
            tabindex: "0",
        });
        const floorNote = h("span.d-small.d-muted");
        const comment = h("input.d-input", {
            type: "text",
            id: uid + "-say",
            "aria-label": t("composer.label"),
            placeholder: t("composer.placeholder"),
            maxlength: "280",
        }) as HTMLInputElement;
        const composer = h("div.dg-composer", null, [
            floorNote,
            h(
                "form",
                {
                    onsubmit: function (e: Event) {
                        e.preventDefault();
                        const text = comment.value.trim();
                        if (!text) return;
                        comment.value = "";
                        st.log.push({ you: text });
                        st.fresh = st.log.length - 1;
                        paint();
                        comment.focus();
                    },
                },
                [comment, h("button.d-btn", { type: "submit", text: t("composer.send") })]
            ),
        ]);
        const live = h("div.dg-pane", null, [head, controls, channel, composer]);
        const main = h("div.dg-main", null, [form, live]);

        /* ── Right: in the room, then the minutes ── */
        const room = h("div.dg-room", { "data-part": "room" });
        const mins = h("div.dg-minutes", { "data-part": "minutes", "aria-live": "polite" });
        const right = h("div.dg-right", null, [room, mins]);

        frame.body.classList.add("dg-wrap");
        frame.body.appendChild(side);
        frame.body.appendChild(h("div.dg-cols", null, [main, right]));

        function paintFlows(): void {
            const last = TURNS[Math.max(0, turnsTaken() - 1)];
            const now =
                st.view === "live" && st.flow === PREMORTEM && st.log.length && last ? last.p : -1;
            const kids: HTMLElement[] = [];
            FLOWS.forEach(function (f, i) {
                const on = i === st.flow;
                kids.push(
                    h(
                        "button.dg-flow",
                        {
                            type: "button",
                            "data-k": "f" + String(i),
                            "aria-pressed": on ? "true" : "false",
                            title: flowTitle(f),
                            onclick: function () {
                                pickFlow(i);
                            },
                        },
                        [h("span.d-trunc", { text: flowTitle(f) })]
                    )
                );
                if (on)
                    kids.push(
                        h("div.dg-about", null, [
                            h("span", { text: t("flows." + f.id + ".tagline") }),
                            f.phases.length
                                ? h(
                                      "ol.dg-phases",
                                      { "aria-label": t("flows.phases") },
                                      f.phases.map((_, j) =>
                                          h("li" + (j === now ? ".dg-now" : ""), {
                                              text: phaseTitle(f, j),
                                          })
                                      )
                                  )
                                : null,
                        ])
                    );
            });
            redraw(flows, kids);
        }

        function button(
            label: string,
            icon: string,
            on: boolean,
            fn: () => void,
            primary?: boolean,
            key?: string
        ): HTMLElement {
            return h("button.d-btn" + (primary ? ".d-btn--primary" : ""), {
                type: "button",
                "data-k": key ?? label,
                disabled: !on,
                html: LSIcon(icon, 12) + "<span>" + R.esc(label) + "</span>",
                onclick: fn,
            });
        }
        function paintMain(): void {
            const setup = st.view === "setup";
            form.hidden = !setup;
            live.hidden = setup;
            const f = FLOWS[st.flow] ?? PRE;
            flowTag.innerHTML = LSIcon("workflow", 10);
            flowTag.appendChild(
                h("span", {
                    text: t("form.flowTag", { workflow: flowTitle(f), count: f.phases.length }),
                })
            );
            if (setup) return;
            const taken = turnsTaken();
            const ended = st.status === "ended";
            const phase = TURNS[taken - 1]?.p ?? 0;
            redraw(head, [
                h("div.dg-title", null, [
                    h("span.d-muted", { html: LSIcon("hash", 14) }),
                    h("b.d-trunc", {
                        text: title.value.trim() || t("defaults.title"),
                        style: "margin-left:-4px",
                    }),
                    h("span.d-badge" + STATUS_CLASS[st.status], { text: t("status." + st.status) }),
                    h("span.dg-tag", {
                        title: t("channel.workflowTitle"),
                        html: LSIcon("workflow", 10) + "<span>" + R.esc(flowTitle(PRE)) + "</span>",
                    }),
                    h("span.dg-tag.dg-tag--now", {
                        text: t("channel.phaseChip", {
                            number: phase + 1,
                            total: PRE.phases.length,
                            title: phaseTitle(PRE, phase),
                        }),
                    }),
                ]),
                h("div.d-row", null, [
                    h("span.d-muted.d-small.d-trunc.d-grow", {
                        text: objective.value.trim() || t("defaults.objective"),
                    }),
                    h("span.d-muted.d-mono", {
                        text: t("channel.turnOf", { turn: taken, max: st.limit }),
                        style: "white-space:nowrap",
                    }),
                ]),
                h(
                    "div.dg-faces.dg-headfaces",
                    { role: "group", "aria-label": t("room.label") },
                    SEATS.map(p => face(p))
                ),
            ]);
            const isLive = st.status === "live";
            redraw(controls, [
                button(
                    t("controls.run"),
                    "play",
                    st.status === "scheduled" || st.status === "human",
                    resume,
                    st.status === "scheduled",
                    "run"
                ),
                button(t("controls.oneTurn"), "step-forward", isLive, oneTurn, false, "one"),
                button(t("controls.runToEnd"), "zap", isLive, runToEnd, isLive, "all"),
                st.status === "human"
                    ? button(t("controls.handBack"), "check", true, handBack, false, "take")
                    : button(t("controls.takeOver"), "hand", !ended, takeOver, false, "take"),
                button(
                    t("controls.addComment"),
                    "message-square",
                    !ended && st.status !== "human",
                    addComment,
                    false,
                    "comment"
                ),
                button(t("controls.end"), "circle-stop", !ended, end, false, "end"),
            ]);
            const rows: HTMLElement[] = [];
            let lastPhase = -1;
            let n = 0;
            st.log.forEach(function (m, i) {
                const turn = "t" in m ? TURNS[m.t] : undefined;
                const who = turn ? seatOf(turn) : YOU;
                if (turn) n++;
                if (turn && turn.p !== lastPhase) {
                    lastPhase = turn.p;
                    rows.push(
                        h("div.dg-phase", null, [
                            h("span", {
                                html:
                                    LSIcon("workflow", 10) +
                                    "<span>" +
                                    R.esc(phaseTitle(PRE, turn.p)) +
                                    "</span>",
                            }),
                        ])
                    );
                }
                rows.push(
                    h("div.dg-msg" + (i === st.fresh ? ".d-fade" : ""), null, [
                        face(who, ".dg-av"),
                        h("div.dg-body", null, [
                            h("div.d-row", null, [
                                h("b", { text: name(who) }),
                                h("span.d-muted.d-small.d-grow", { text: role(who) }),
                                turn
                                    ? h("span.d-muted.d-mono", { text: t("channel.turn", { n }) })
                                    : null,
                            ]),
                            h("p", { text: "t" in m ? turnText(m.t) : m.you }),
                        ]),
                    ])
                );
            });
            if (!st.log.length) rows.push(h("p.dg-note", { text: t("channel.nothingSaid") }));
            if (ended)
                rows.push(
                    h("div.d-row.dg-note", null, [
                        h("span.d-grow", { text: t("channel.ended") }),
                        h("button.d-btn", {
                            type: "button",
                            "data-k": "new",
                            html:
                                LSIcon("plus", 12) +
                                "<span>" +
                                R.esc(t("channel.newMeeting")) +
                                "</span>",
                            onclick: function () {
                                pickFlow(PREMORTEM);
                            },
                        }),
                    ])
                );
            redraw(channel, rows);
            channel.scrollTop = channel.scrollHeight;
            st.fresh = -1;
            composer.hidden = ended || !st.compose;
            floorNote.textContent =
                st.status === "human" ? t("composer.haveFloor") : t("composer.lands");
        }

        function paintRight(): void {
            const setup = st.view === "setup";
            const policy = POLICIES[st.policy] ?? "moderated";
            right.className = "dg-right" + (setup ? " dg-right--setup" : "");
            if (setup) {
                room.className = "dg-room";
                redraw(room, [
                    h("div.d-row", null, [
                        h("span.d-label.d-grow", { text: t("room.label") }),
                        h("span.d-muted.d-small", {
                            text: t("room.seated", { count: SEATS.length, total: 10 }),
                        }),
                    ]),
                    h(
                        "div.d-col",
                        { style: "gap:2px" },
                        SEATS.map(function (p, i) {
                            return h("div.dg-seat", null, [
                                face(p),
                                h("b", { text: name(p), style: "font-weight:500" }),
                                h("span.d-muted.d-small.d-trunc.d-grow", { text: role(p) }),
                                i === st.chair && policy === "moderated"
                                    ? h("span.d-badge.d-badge--accent", { text: t("room.chair") })
                                    : null,
                            ]);
                        })
                    ),
                    h("span.d-label", { text: t("room.whoSpeaks"), style: "margin-top:2px" }),
                    h(
                        "div.d-seg.dg-seg",
                        { role: "group", "aria-label": t("room.whoSpeaks") },
                        POLICIES.map(function (p, i) {
                            return h("button", {
                                type: "button",
                                "data-k": "pol" + String(i),
                                "aria-pressed": i === st.policy ? "true" : "false",
                                text: t("policies." + p + ".label"),
                                onclick: function () {
                                    st.policy = i;
                                    paint();
                                },
                            });
                        })
                    ),
                    h("span.d-muted.d-small", { text: t("policies." + policy + ".description") }),
                    h("div.dg-two", null, [
                        h("div.dg-field", null, [
                            h("label", { for: uid + "-chair", text: t("room.chair") }),
                            h(
                                "select.d-input",
                                {
                                    id: uid + "-chair",
                                    "data-k": "chair",
                                    disabled: policy !== "moderated",
                                    onchange: function (e: Event) {
                                        st.chair = Number((e.target as HTMLSelectElement).value);
                                        paint();
                                    },
                                },
                                SEATS.map((p, i) =>
                                    h("option", {
                                        value: String(i),
                                        selected: i === st.chair,
                                        text: name(p),
                                    })
                                )
                            ),
                        ]),
                        h("div.dg-field", null, [
                            h("label", { for: uid + "-limit", text: t("room.turnLimit") }),
                            h("input.d-input", {
                                type: "number",
                                id: uid + "-limit",
                                "data-k": "limit",
                                min: "1",
                                max: "60",
                                value: String(st.limit),
                                onchange: function (e: Event) {
                                    const v = Math.round(
                                        Number((e.target as HTMLInputElement).value)
                                    );
                                    st.limit = Math.max(1, Math.min(60, v || 10));
                                    paint();
                                },
                            }),
                        ]),
                    ]),
                ]);
            } else {
                const upNext = TURNS[turnsTaken()];
                const next =
                    st.status !== "ended" && turnsLeft() > 0 && upNext ? seatOf(upNext) : null;
                room.className = "dg-room dg-room--live";
                redraw(room, [
                    h("div.d-row", null, [
                        h("span.d-label.d-grow", { text: t("room.label") }),
                        h("span.d-muted.d-small", {
                            text: t("room.policy", { policy }),
                        }),
                    ]),
                    h("div.d-row", null, [
                        h(
                            "div.dg-faces",
                            null,
                            SEATS.map(p =>
                                face(p, p === next && st.status === "live" ? ".dg-next" : "")
                            )
                        ),
                        h("span.d-muted.d-small.d-trunc.d-grow", {
                            style: "text-align:right",
                            text:
                                st.status === "ended"
                                    ? ""
                                    : st.status === "human"
                                      ? t("room.youHaveFloor")
                                      : next
                                        ? t("room.upNext", { name: name(next) })
                                        : "",
                        }),
                    ]),
                ]);
            }
            const M = minutes(setup ? [] : st.log);
            function sec(
                label: string,
                items: Item[],
                empty: string,
                lead: "saidBy" | "owner"
            ): HTMLElement {
                return h(
                    "div.dg-sec",
                    null,
                    [h("span.d-label", { text: label })].concat(
                        items.length
                            ? items.map(it =>
                                  h("p.dg-mi", null, [
                                      h("span.dg-who." + it.who.tint, {
                                          text: name(it.who),
                                          title: t("minutes." + lead, { name: name(it.who) }),
                                      }),
                                      it.text,
                                  ])
                              )
                            : [h("p.dg-mi.d-muted", { text: empty })]
                    )
                );
            }
            redraw(mins, [
                h("span.d-h", { text: t("minutes.title") }),
                sec(t("minutes.decisions"), M.decisions, t("minutes.noDecisions"), "saidBy"),
                sec(t("minutes.actionItems"), M.actions, t("minutes.noActionItems"), "owner"),
                sec(t("minutes.keyPoints"), M.points, t("minutes.noKeyPoints"), "saidBy"),
                h("div.dg-foot", null, [
                    setup
                        ? null
                        : h("div", {
                              text: t("minutes.stats", { turns: M.turns, humans: M.humans }),
                          }),
                    h("div", { text: t("minutes.note") }),
                ]),
            ]);
        }

        function paint(): void {
            paintFlows();
            paintMain();
            paintRight();
            D.focus(root, PARTS[st.step]);
        }

        /* ── What the controls do ── */
        function take(): void {
            if (turnsLeft() < 1) return;
            st.log.push({ t: turnsTaken() });
            st.fresh = st.log.length - 1;
            if (turnsLeft() < 1) finish();
        }
        function finish(): void {
            st.status = "ended";
            st.compose = false;
        }
        function oneTurn(): void {
            tl.cancel();
            take();
            paint();
        }
        /** Play the turns that are left, once, then the meeting is over. */
        function runToEnd(): void {
            tl.cancel();
            const left = turnsLeft();
            const gap = Math.min(420, Math.round(2200 / Math.max(1, left)));
            for (let i = 0; i < left; i++)
                tl.at(i * gap, function () {
                    take();
                    paint();
                });
            if (!left) {
                finish();
                paint();
            }
        }
        function resume(): void {
            tl.cancel();
            st.status = "live";
            if (!st.log.length) take();
            paint();
        }
        function takeOver(): void {
            tl.cancel();
            st.status = "human";
            st.compose = true;
            paint();
            comment.focus();
        }
        function handBack(): void {
            st.status = "live";
            paint();
        }
        function addComment(): void {
            st.compose = true;
            paint();
            comment.focus();
        }
        function end(): void {
            tl.cancel();
            finish();
            paint();
        }
        /** A new meeting is scheduled until someone presses Run. */
        function start(): void {
            tl.cancel();
            if (st.flow !== PREMORTEM) {
                st.flow = PREMORTEM;
                R.toast(t("form.startNote"));
            }
            st.view = "live";
            st.status = "scheduled";
            st.log = [];
            st.compose = false;
            paint();
        }
        /** Picking a workflow opens a new meeting from it. */
        function pickFlow(i: number): void {
            tl.cancel();
            st.flow = i;
            st.view = "setup";
            st.compose = false;
            paint();
        }
        function fill(): void {
            title.value = t("defaults.title");
            objective.value = t("defaults.objective");
            agenda.value = t("defaults.agenda");
        }

        function setStep(i: number, o?: StepOptions): void {
            tl.cancel();
            st.step = i;
            st.flow = PREMORTEM;
            st.compose = false;
            st.fresh = -1;
            fill();
            if (i < 3) {
                st.view = "setup";
                st.log = [];
                if (i === 2) {
                    st.policy = 1;
                    st.chair = 0;
                    st.limit = 10;
                }
            } else {
                st.view = "live";
                st.limit = Math.max(st.limit, TURNS.length);
                const upTo = i === 3 ? 5 : TURNS.length;
                st.status = i === 3 ? "live" : "ended";
                st.log = [];
                if (i === 3 && !o?.instant) {
                    // The five turns arrive one after another, once.
                    st.log.push({ t: 0 });
                    for (let n = 1; n < upTo; n++)
                        tl.at(n * 280, function () {
                            st.log.push({ t: st.log.length });
                            st.fresh = st.log.length - 1;
                            paint();
                        });
                } else for (let n = 0; n < upTo; n++) st.log.push({ t: n });
            }
            paint();
            // If a host gives the window less height than it wants, bring the ringed part into view inside its own scroll box.
            D.fit(root);
        }

        fill();
        for (let n = 0; n < 5; n++) st.log.push({ t: n });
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
