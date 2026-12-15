"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { useAccelerators } from "./context";

interface IntroContextValue {
    /** The intro takes the Programs screen's place. */
    visible: boolean;
    /** "Browse first": the list from now on, in this browser. */
    dismiss: () => void;
    /** ⋯ › About: the intro again, until it is dismissed. */
    show: () => void;
}

const Context = createContext<IntroContextValue | null>(null);

/**
 * The Programs screen's first visit. The intro shows until the company has a
 * scored Program or the user chooses to browse; the ⋯ menu brings it back.
 * Dismissal is remembered per workspace in this browser.
 */
export function IntroProvider({
    children,
    storageScope,
}: {
    children: ReactNode;
    storageScope?: string | null;
}) {
    const { home } = useAccelerators();
    const key = `accelerators.intro.v1:${storageScope ?? "local"}`;
    // Unknown until storage is read, so the intro never flashes for someone who dismissed it.
    const [dismissed, setDismissed] = useState<boolean | null>(null);
    const [forced, setForced] = useState(false);

    useEffect(() => {
        try {
            setDismissed(window.localStorage.getItem(key) === "dismissed");
        } catch {
            setDismissed(false);
        }
    }, [key]);

    const dismiss = useCallback(() => {
        setForced(false);
        setDismissed(true);
        try {
            window.localStorage.setItem(key, "dismissed");
        } catch {
            /* Storage is optional: the intro then returns on the next visit. */
        }
    }, [key]);
    const show = useCallback(() => setForced(true), []);

    const scored = home?.programs.some(view => view.freshness.status !== "not_assessed") ?? false;
    const visible =
        !!home && home.programs.length > 0 && (forced || (dismissed === false && !scored));
    return <Context.Provider value={{ visible, dismiss, show }}>{children}</Context.Provider>;
}

export function useIntro(): IntroContextValue {
    const value = useContext(Context);
    if (!value) throw new Error("useIntro requires IntroProvider");
    return value;
}
