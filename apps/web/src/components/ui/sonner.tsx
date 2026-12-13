"use client";

import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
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

/**
 * On a phone a top toast spans the screen and covers the tab bar, the one row
 * every screen navigates by, so there toasts rise from the bottom instead,
 * clear of the home indicator. Wider windows keep the position asked for.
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
                props.mobileOffset ?? { bottom: "calc(16px + env(safe-area-inset-bottom))" }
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

export { isToastTarget, Toaster };
