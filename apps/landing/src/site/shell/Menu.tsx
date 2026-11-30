"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { ChevronDown, Menu as MenuIcon, X } from "lucide-react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import { menuStore, openSearch, useMenuOpen } from "./stores";

export const MENU_ID = "site-menu";

/** The visible trigger of the menu (the Product button on a wide screen, the menu button on a phone). */
function shownTrigger(): HTMLElement | null {
    const triggers = document.querySelectorAll<HTMLElement>(`[aria-controls="${MENU_ID}"]`);
    return Array.from(triggers).find(el => el.offsetParent !== null) ?? null;
}

/** "Product" in the header's navigation: opens the menu of apps. `active` on an app or job page. */
export function ProductButton({ label, active = false }: { label: string; active?: boolean }) {
    const open = useMenuOpen();
    return (
        <button
            type="button"
            className={cn("a-nav__link a-nav__menu", active && "is-on")}
            aria-expanded={open}
            aria-controls={MENU_ID}
            onClick={() => menuStore.set(!open)}
        >
            {label}
            <ChevronDown aria-hidden="true" size={14} />
        </button>
    );
}

/** The phone layout's menu button: the same menu, with the site's other pages in it. */
export function MenuToggle({ openLabel, closeLabel }: { openLabel: string; closeLabel: string }) {
    const open = useMenuOpen();
    const label = open ? closeLabel : openLabel;
    return (
        <Button
            type="button"
            variant="ghost"
            size="icon"
            className="a-burger"
            aria-expanded={open}
            aria-controls={MENU_ID}
            aria-label={label}
            title={label}
            onClick={() => menuStore.set(!open)}
        >
            {open ? (
                <X aria-hidden="true" className="size-5" />
            ) : (
                <MenuIcon aria-hidden="true" className="size-5" />
            )}
        </Button>
    );
}

/** Opens search from inside the menu (the phone layout lists it with the site's pages). */
export function MenuSearchButton({ children }: { children: ReactNode }) {
    return (
        <button type="button" onClick={openSearch}>
            {children}
        </button>
    );
}

/**
 * The Product menu: the apps by group, "Start from the job", and on a phone
 * the site's other pages. Its contents are rendered on the server and passed
 * in as children; this only opens and closes it.
 *
 * Open, it takes focus (the first app), and the page behind it is out of
 * reach (inert), so Tab stays in the header and the menu. Escape closes it
 * and puts focus back on the button that opened it; so does a click outside
 * the header. Following a link closes it.
 */
export function MenuPanel({ label, children }: { label: string; children: ReactNode }) {
    const open = useMenuOpen();
    const panel = useRef<HTMLElement>(null);
    const wasOpen = useRef(false);

    useEffect(() => {
        const el = panel.current;
        if (!el) return;
        const header = el.closest("header");
        const behind = [document.getElementById("main"), document.querySelector("footer")].filter(
            (node): node is HTMLElement => node instanceof HTMLElement
        );
        if (!open) {
            if (wasOpen.current) {
                wasOpen.current = false;
                for (const node of behind) node.inert = false;
                document.documentElement.removeAttribute("data-menu-open");
            }
            return;
        }
        wasOpen.current = true;
        for (const node of behind) node.inert = true;
        document.documentElement.setAttribute("data-menu-open", "");
        el.querySelector<HTMLElement>("a[href]")?.focus();

        const close = (restoreFocus: boolean) => {
            const trigger = restoreFocus ? shownTrigger() : null;
            menuStore.set(false);
            trigger?.focus();
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") close(true);
        };
        const onPointer = (event: MouseEvent) => {
            if (header && event.target instanceof Node && !header.contains(event.target))
                close(false);
        };
        const onLink = (event: MouseEvent) => {
            if (event.target instanceof Element && event.target.closest("a[href]")) close(false);
        };
        document.addEventListener("keydown", onKey);
        document.addEventListener("click", onPointer);
        el.addEventListener("click", onLink);
        return () => {
            document.removeEventListener("keydown", onKey);
            document.removeEventListener("click", onPointer);
            el.removeEventListener("click", onLink);
        };
    }, [open]);

    // A page restored from the back/forward cache must not come back with the menu open.
    useEffect(() => {
        const onShow = (event: PageTransitionEvent) => {
            if (event.persisted) menuStore.set(false);
        };
        window.addEventListener("pageshow", onShow);
        return () => window.removeEventListener("pageshow", onShow);
    }, []);

    return (
        <nav id={MENU_ID} ref={panel} aria-label={label} className={cn("a-menu")} hidden={!open}>
            {children}
        </nav>
    );
}
