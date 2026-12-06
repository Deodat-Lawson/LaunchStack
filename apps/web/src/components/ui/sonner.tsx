"use client";

import { useTheme } from "next-themes";
import { Toaster as Sonner, type ToasterProps } from "sonner";

const Toaster = ({ ...props }: ToasterProps) => {
    const { theme = "system" } = useTheme();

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
