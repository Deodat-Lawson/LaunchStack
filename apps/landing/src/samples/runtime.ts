/*
 * The runtime every sample shares: a small DOM helper, the sample window's
 * chrome, the ring around the part a step is about, and timed steps that stop
 * when they are done.
 *
 * The samples are scripted pictures of the app, written as plain DOM code.
 * They are loaded only on the page that shows them, and nothing here runs
 * until a page mounts one. A sample module looks like:
 *
 *   import { D, R, type Sample } from "./runtime";
 *   import { LSIcon } from "./icons";
 *   const sample: Sample = {
 *       steps: 5,
 *       mount(root, opts) {
 *           const t = opts.t;          // every word comes from the catalogue
 *           ...
 *           return { setStep(i, o) {}, destroy() {} };
 *       },
 *   };
 *   export default sample;
 *
 * Every word a sample shows comes from `opts.t(key, values)`, which reads the
 * sample's own catalogue (src/messages/<locale>/samples/<id>.json). See
 * README.md in this folder.
 */
import { LSAnyIcon } from "./icons";

/** Reads one entry of the sample's catalogue, ICU-formatted with `values`. */
export type Translate = (key: string, values?: Record<string, string | number>) => string;

export interface StepOptions {
    /** Draw the step's final state at once, with no animation. */
    instant?: boolean;
}

export interface SampleOptions {
    /** Every word the sample shows: its own catalogue, in the page's language. */
    t: Translate;
    /** "en" or "zh-CN". */
    locale: string;
    /** The visitor asked for less motion: draw each state at once. */
    reduced: boolean;
    /** Open another app's page (a hand-off button inside the sample). */
    go?: (app: string) => void;
}

export interface SampleController {
    setStep: (i: number, o?: StepOptions) => void;
    destroy: () => void;
}

export interface Sample {
    /** How many steps the app's journey has. */
    steps: number;
    mount: (root: HTMLElement, opts: SampleOptions) => SampleController;
}

export interface MountedSample extends SampleController {
    steps: number;
    id: string;
}

type Handler = (e: Event) => void;
export type AttrValue = string | number | boolean | null | undefined | Handler;
export type Attrs = Record<string, AttrValue>;
export type Kid = Node | string | number | null | undefined | false;

export interface FrameOptions {
    icon: string;
    title: string;
    tabs?: string[];
    active?: number;
    tag?: string;
}

export interface Frame {
    win: HTMLElement;
    body: HTMLElement;
    bar: HTMLElement;
    setTab: (i: number) => void;
}

export interface Timeline {
    at: (ms: number, fn: () => void) => Timeline;
    cancel: () => void;
}

/** Words the runtime itself shows, in the page's language. Set by the host. */
const words = { sampleData: "Sample data" };
export function configure(o: { sampleData?: string }): void {
    if (o.sampleData) words.sampleData = o.sampleData;
}

let toastEl: HTMLElement | null = null;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function reduced(): boolean {
    return (
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
}

function esc(s: string | number | null | undefined): string {
    const map: Record<string, string> = {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
    };
    return String(s ?? "").replace(/[&<>"']/g, c => map[c] ?? c);
}

/** h("div.card", { onclick: fn, "data-x": 1 }, [children or strings]) */
function h(sel: string, attrs?: Attrs | null, kids?: Kid | Kid[]): HTMLElement {
    const parts = sel.split(".");
    const first = parts[0];
    const el = document.createElement(first?.length ? first : "div");
    if (parts.length > 1) el.className = parts.slice(1).join(" ");
    if (attrs)
        for (const [k, v] of Object.entries(attrs)) {
            if (v == null || v === false) continue;
            if (typeof v === "function") {
                if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
            } else if (k === "html") el.innerHTML = String(v);
            else if (k === "text") el.textContent = String(v);
            else el.setAttribute(k, v === true ? "" : String(v));
        }
    const list = Array.isArray(kids) ? kids : [kids];
    for (const k of list) {
        if (k == null || k === false) continue;
        el.appendChild(
            typeof k === "string" || typeof k === "number" ? document.createTextNode(String(k)) : k
        );
    }
    return el;
}

/** A short note at the foot of the page, for what a sample cannot really do. */
function toast(msg: string): void {
    if (!toastEl) {
        toastEl = h("div.ls-toast", { role: "status", "aria-live": "polite" });
        document.body.appendChild(toastEl);
    }
    const el = toastEl;
    el.textContent = msg;
    el.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        el.classList.remove("is-on");
    }, 3200);
}

export const R = { reduced, esc, h, toast };

const cssDone = new Set<string>();
/** When the last callback any sample has scheduled is due. */
let busyUntil = 0;

interface FitState {
    timer: ReturnType<typeof setTimeout> | undefined;
    runs: number;
    owed: boolean;
    run: () => void;
}
const fitState = new WeakMap<HTMLElement, FitState>();

/** A sample's own styles, added once per page. */
function css(id: string, text: string): void {
    if (cssDone.has(id)) return;
    cssDone.add(id);
    const s = document.createElement("style");
    s.setAttribute("data-demo-css", id);
    s.textContent = text;
    document.head.appendChild(s);
}

/** The standard window chrome: the app's name, the screen it is on, and "Sample data". */
function frame(rootEl: HTMLElement, o: FrameOptions): Frame {
    const tabs = (o.tabs ?? []).map((label, i) =>
        h("span.d-tab" + (i === (o.active ?? 0) ? ".is-on" : ""), { text: label })
    );
    const bar = h("div.d-bar", null, [
        h("span.d-bar__app", { html: LSAnyIcon(o.icon, 14) + "<b>" + esc(o.title) + "</b>" }),
        tabs.length ? h("span.d-tabs", null, tabs) : null,
        h("span.d-bar__fill"),
        h("span.d-sample", { text: o.tag ?? words.sampleData }),
    ]);
    const body = h("div.d-body");
    const win = h("div.d-win", null, [bar, body]);
    rootEl.appendChild(win);
    return {
        win,
        body,
        bar,
        setTab: (i: number) => {
            tabs.forEach((tabEl, j) => tabEl.classList.toggle("is-on", i === j));
        },
    };
}

/** Mark the part of a sample the current step is about. */
function focus(rootEl: HTMLElement, part: string | null | undefined): void {
    rootEl.querySelectorAll("[data-part].is-focus").forEach(el => el.classList.remove("is-focus"));
    if (!part) return;
    rootEl
        .querySelectorAll('[data-part~="' + part + '"]')
        .forEach(el => el.classList.add("is-focus"));
}

/**
 * For a sample in a height-limited slot (`.d-fit`). When it is taller than its
 * window, the window scrolls inside itself (kit.css). This brings what the
 * current step rings into view, in the window and in any column of the sample
 * that scrolls on its own.
 */
function fit(rootEl: HTMLElement): void {
    if (!rootEl.isConnected) return;
    const win = rootEl.querySelector<HTMLElement>(".d-win");
    if (!win) return;
    if (win.scrollHeight > win.clientHeight + 1) rootEl.classList.add("is-tall");
    const parts = Array.from(rootEl.querySelectorAll<HTMLElement>("[data-part].is-focus")).filter(
        el => el.getClientRects().length > 0
    );
    if (!parts.length) return;
    const bar = win.querySelector<HTMLElement>(".d-bar");
    // Every box that can scroll around a ringed part, innermost first.
    const boxes: HTMLElement[] = [];
    for (const el of parts)
        for (let b = el.parentElement; b && b !== document.body; b = b.parentElement)
            if (!boxes.includes(b)) boxes.push(b);
    const depth = (el: HTMLElement): number => {
        let n = 0;
        for (let p: HTMLElement | null = el; p; p = p.parentElement) n++;
        return n;
    };
    boxes
        .sort((a, b) => depth(b) - depth(a))
        .forEach(box => {
            if (box.scrollHeight <= box.clientHeight + 1) return;
            if (!/auto|scroll/.test(getComputedStyle(box).overflowY)) return;
            // Everything ringed inside this box, as one; when it is taller than the room, its top wins.
            let t = Infinity;
            let b = -Infinity;
            for (const el of parts) {
                if (!box.contains(el)) continue;
                const r = el.getBoundingClientRect();
                t = Math.min(t, r.top);
                b = Math.max(b, r.bottom);
            }
            const edge = box.getBoundingClientRect().top + box.clientTop;
            const top = edge + (box === win && bar ? bar.offsetHeight : 0) + 8;
            const bottom = edge + box.clientHeight - 8;
            if (t < top) box.scrollTop += t - top;
            else if (b > bottom) box.scrollTop += Math.min(t - top, b - bottom);
        });
}

/**
 * Call after a step is set. Runs fit as the step draws (40 ms, 450 ms, 1.3 s)
 * and once more after the sample's last timed callback, so the ringed part is
 * in view when everything has settled. Then nothing is left running. While the
 * reader is scrolling over the sample, the remaining runs wait until 1.2 s
 * after they stop.
 */
function fitSoon(rootEl: HTMLElement): void {
    let st = fitState.get(rootEl);
    if (!st) {
        const state: FitState = { timer: undefined, runs: 0, owed: false, run: () => undefined };
        state.run = () => {
            if (!rootEl.isConnected) return;
            fit(rootEl);
            state.runs++;
            const quietIn = busyUntil - Date.now();
            const next =
                state.runs === 1
                    ? 410
                    : state.runs === 2
                      ? 850
                      : quietIn > -400
                        ? Math.max(quietIn + 400, 300)
                        : 0;
            if (next && state.runs < 16) state.timer = setTimeout(state.run, next);
            else state.owed = false;
        };
        for (const type of ["wheel", "touchmove", "pointerdown", "keydown"])
            rootEl.addEventListener(
                type,
                () => {
                    if (!state.owed) return;
                    clearTimeout(state.timer);
                    state.timer = setTimeout(state.run, 1200);
                },
                { passive: true }
            );
        fitState.set(rootEl, state);
        st = state;
    }
    st.owed = true;
    st.runs = 0;
    clearTimeout(st.timer);
    st.timer = setTimeout(st.run, 40);
}

/**
 * A cancellable chain of timed callbacks. Nothing keeps running after the last
 * one. A page that paces whole steps ("Play the journey") passes { host: true },
 * so its long schedule is not mistaken for a sample still drawing, and it keeps
 * its pace with reduced motion, where a sample's own animations draw at once.
 */
function timeline(o?: { host?: boolean }): Timeline {
    let timers: ReturnType<typeof setTimeout>[] = [];
    const host = !!o?.host;
    const tl: Timeline = {
        at: (ms, fn) => {
            const wait = reduced() && !host ? 0 : ms;
            if (!host) busyUntil = Math.max(busyUntil, Date.now() + wait);
            timers.push(setTimeout(fn, wait));
            return tl;
        },
        cancel: () => {
            timers.forEach(clearTimeout);
            timers = [];
        },
    };
    return tl;
}

export const D = { css, frame, focus, fit, fitSoon, timeline };

let listening = false;
let refit: ReturnType<typeof setTimeout> | undefined;
function listen(): void {
    if (listening) return;
    listening = true;
    window.addEventListener("resize", () => {
        clearTimeout(refit);
        refit = setTimeout(() => {
            document.querySelectorAll<HTMLElement>(".d-fit").forEach(fit);
        }, 150);
    });
}

/** Mount a loaded sample into `el`. Returns its controller. */
export function mount(
    def: Sample,
    id: string,
    el: HTMLElement,
    opts: Omit<SampleOptions, "reduced">
): MountedSample {
    listen();
    el.classList.add("d-root");
    el.setAttribute("data-demo", id);
    el.textContent = "";
    const ctl = def.mount(el, { ...opts, reduced: reduced() });
    document.dispatchEvent(new CustomEvent("ls:demo", { detail: { id } }));
    return { setStep: ctl.setStep, destroy: ctl.destroy, steps: def.steps, id };
}
