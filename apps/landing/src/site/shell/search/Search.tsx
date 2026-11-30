"use client";

import { lazy, Suspense, useEffect, useState, type ComponentProps, type ReactNode } from "react";

import { Button } from "~/components/ui/button";

import { openSearch, searchStore, useSearchOpen } from "../stores";

import type { SearchLabels } from "./types";

// The dialog, Radix and the index are loaded the first time search is asked
// for (or about to be: pointing at a search button warms them), never with
// the page.
const loadDialog = () => import("./SearchDialog");
const SearchDialog = lazy(loadDialog);

let warmed = false;
/** Start loading the dialog and the index before they are needed. */
export function warmSearch(indexUrl: string): void {
    if (warmed) return;
    warmed = true;
    void loadDialog().then(module => module.prefetchIndex(indexUrl));
}

type ButtonProps = ComponentProps<typeof Button>;

/** A button that opens search. Use it anywhere; the one SearchRoot in the shell does the rest. */
export function SearchButton({
    indexUrl,
    label,
    variant,
    size,
    className,
    children,
}: {
    indexUrl: string;
    /** The accessible name, when the visible text is not enough ("Search the site"). */
    label?: string;
    variant: ButtonProps["variant"];
    size?: ButtonProps["size"];
    className?: string;
    children: ReactNode;
}) {
    return (
        <Button
            type="button"
            variant={variant}
            size={size}
            className={className}
            aria-label={label}
            aria-haspopup="dialog"
            onClick={event => openSearch(event.currentTarget)}
            onPointerEnter={() => warmSearch(indexUrl)}
            onFocus={() => warmSearch(indexUrl)}
        >
            {children}
        </Button>
    );
}

/** ⌘K (Ctrl+K) opens search on every page; the dialog mounts the first time it is asked for. */
export function SearchRoot({ indexUrl, labels }: { indexUrl: string; labels: SearchLabels }) {
    const open = useSearchOpen();
    const [wanted, setWanted] = useState(false);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
                event.preventDefault();
                if (searchStore.get()) searchStore.set(false);
                else openSearch();
            }
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, []);

    useEffect(() => {
        if (open) setWanted(true);
    }, [open]);

    // A page restored from the back/forward cache comes back with search closed.
    useEffect(() => {
        const onShow = (event: PageTransitionEvent) => {
            if (event.persisted) searchStore.set(false);
        };
        window.addEventListener("pageshow", onShow);
        return () => window.removeEventListener("pageshow", onShow);
    }, []);

    if (!wanted) return null;
    return (
        <Suspense fallback={null}>
            <SearchDialog
                open={open}
                onOpenChange={next => searchStore.set(next)}
                indexUrl={indexUrl}
                labels={labels}
            />
        </Suspense>
    );
}
