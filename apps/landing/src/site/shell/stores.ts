"use client";

/*
 * Two pieces of state the shell's client islands share: whether the Product
 * menu is open, and whether search has been asked for. The triggers sit in
 * different places (the header's Product button and the phone menu button;
 * the header, the menu and the footer for search), so each is a tiny store
 * rather than React context, which would need one provider around the page.
 */
import { useSyncExternalStore } from "react";

function store(initial: boolean) {
    let value = initial;
    const listeners = new Set<() => void>();
    return {
        get: () => value,
        set: (next: boolean) => {
            if (value === next) return;
            value = next;
            for (const listener of listeners) listener();
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}

export const menuStore = store(false);
export const searchStore = store(false);

export function useMenuOpen(): boolean {
    return useSyncExternalStore(menuStore.subscribe, menuStore.get, () => false);
}

export function useSearchOpen(): boolean {
    return useSyncExternalStore(searchStore.subscribe, searchStore.get, () => false);
}

/** Open search from anywhere (a button, the menu, ⌘K). */
export function openSearch(): void {
    menuStore.set(false);
    searchStore.set(true);
}

/** Flip the theme next-themes keeps. Reads the page, not React state, so it works before hydration settles. */
export function nextTheme(): "light" | "dark" {
    return document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
}
