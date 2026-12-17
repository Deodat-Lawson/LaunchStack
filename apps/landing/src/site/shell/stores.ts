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

let returnFocus: HTMLElement | null = null;

/**
 * Open search from anywhere (a button, the menu, ⌘K). `from` is what opened
 * it; focus goes back there when search closes (else to whatever had focus).
 */
export function openSearch(from?: Element | null): void {
    const el = from ?? document.activeElement;
    returnFocus = el instanceof HTMLElement && el !== document.body ? el : null;
    menuStore.set(false);
    searchStore.set(true);
}

/** The control the menu opens from that is on screen (Product, or the phone layout's menu button). */
export function visibleMenuTrigger(): HTMLElement | null {
    const triggers = document.querySelectorAll<HTMLElement>('[aria-controls="site-menu"]');
    return Array.from(triggers).find(el => el.offsetParent !== null) ?? null;
}

/**
 * Where focus goes when search closes: what opened it, or, when that was in
 * the menu (closed by then), the menu's button.
 */
export function searchReturnFocus(): HTMLElement | null {
    const el = returnFocus;
    returnFocus = null;
    if (el?.isConnected && el.offsetParent !== null) return el;
    return el ? visibleMenuTrigger() : null;
}

/** Flip the theme next-themes keeps. Reads the page, not React state, so it works before hydration settles. */
export function nextTheme(): "light" | "dark" {
    return document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
}
