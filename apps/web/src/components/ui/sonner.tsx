"use client";

import { useTheme } from "next-themes";
import { useEffect, useState, type RefObject } from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

/** Sonner's own phone breakpoint: at or below it toasts span the screen. */
const PHONE_QUERY = "(max-width: 600px)";

/** Whether the window is phone-narrow. False on the server and on first paint. */
function usePhoneViewport(): boolean {
    const [phone, setPhone] = useState(false);
    useEffect(() => {
        if (typeof window.matchMedia !== "function") return;
        const query = window.matchMedia(PHONE_QUERY);
        const update = () => setPhone(query.matches);
        update();
        query.addEventListener("change", update);
        return () => query.removeEventListener("change", update);
    }, []);
    return phone;
}

/** What a phone toast must not cover: the elements `useToastClearance` registers. */
const kept = new Set<HTMLElement>();
let observer: ResizeObserver | null = null;

/**
 * Sets `--toast-clearance` to the height a phone toast has to rise by to clear
 * every registered element that is on screen and sits in the lower half of
 * it. One hidden in a background tab measures zero and does not count.
 */
function updateClearance() {
    const screen = window.innerHeight;
    let clearance = 0;
    for (const el of kept) {
        const box = el.getBoundingClientRect();
        if (box.height === 0 || box.bottom < screen / 2) continue;
        clearance = Math.max(clearance, screen - box.top);
    }
    // Never so far that the toast leaves the top of the screen.
    clearance = Math.min(clearance, screen * 0.6);
    const root = document.documentElement.style;
    if (clearance > 0) root.setProperty("--toast-clearance", `${Math.ceil(clearance)}px`);
    else root.removeProperty("--toast-clearance");
}

/**
 * Keeps phone toasts, which rise from the bottom, above `ref`'s element while
 * it is on screen: the chat input, which a toast would otherwise cover just
 * when someone is typing in it. No effect on wider windows, where toasts sit
 * in a corner.
 */
function useToastClearance(ref: RefObject<HTMLElement | null>) {
    useEffect(() => {
        const el = ref.current;
        if (!el || typeof ResizeObserver === "undefined") return;
        observer ??= new ResizeObserver(updateClearance);
        if (kept.size === 0) window.addEventListener("resize", updateClearance);
        kept.add(el);
        observer.observe(el);
        updateClearance();
        return () => {
            kept.delete(el);
            observer?.unobserve(el);
            if (kept.size === 0) window.removeEventListener("resize", updateClearance);
            updateClearance();
        };
    }, [ref]);
}

/**
 * On a phone a top toast spans the screen and covers the tab bar, the one row
 * every screen navigates by, so there toasts rise from the bottom instead,
 * clear of the home indicator and of the chat input (`useToastClearance`).
 * Wider windows keep the position asked for.
 */
const Toaster = ({ position, ...props }: ToasterProps) => {
    const { theme = "system" } = useTheme();
    const phone = usePhoneViewport();

    return (
        <Sonner
            theme={theme as ToasterProps["theme"]}
            className="toaster group"
            style={
                {
                    "--normal-bg": "var(--panel)",
                    "--normal-text": "var(--ink)",
                    "--normal-border": "var(--line)",
                    // A modal (the phone's sidebar drawer, a dialog) turns pointer
                    // events off outside itself; a toast's Undo must still take a tap.
                    pointerEvents: "auto",
                } as React.CSSProperties
            }
            {...props}
            position={phone ? "bottom-center" : position}
            mobileOffset={
                props.mobileOffset ?? {
                    bottom: "max(calc(16px + env(safe-area-inset-bottom)), calc(var(--toast-clearance, 0px) + 8px))",
                }
            }
        />
    );
};

/**
 * Is `target` inside a toast? A tap on a toast's Undo is not a tap "outside"
 * an open sheet or dialog: it must not close it.
 */
function isToastTarget(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest("[data-sonner-toaster]") !== null;
}

export { isToastTarget, Toaster, useToastClearance };
