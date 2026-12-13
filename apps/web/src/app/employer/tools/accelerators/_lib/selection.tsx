"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

import { MAX_PROGRAMS_PER_RUN } from "@launchstack/pipelines/accelerators/fit";

/**
 * Programs picked by hand for one scoring run. It lives with the tool, not the
 * list, so it outlasts a page change, a new filter or a look at a Program and
 * back; it holds at most one run's worth.
 */
interface ProgramSelection {
    /** Rows show checkboxes. */
    selecting: boolean;
    setSelecting: (selecting: boolean) => void;
    selected: ReadonlySet<string>;
    /** Whether another Program can be added; a run scores at most MAX_PROGRAMS_PER_RUN. */
    full: boolean;
    /** Adds or removes these Programs; adding stops when the selection is full. */
    select: (programIds: readonly string[], on: boolean) => void;
    clear: () => void;
}

const Context = createContext<ProgramSelection | null>(null);

/** Adds ids up to the cap, in the order given; removes them all. */
export function nextSelection(
    current: ReadonlySet<string>,
    programIds: readonly string[],
    on: boolean,
    max = MAX_PROGRAMS_PER_RUN
): Set<string> {
    const next = new Set(current);
    for (const id of programIds) {
        if (!on) next.delete(id);
        else if (next.size < max) next.add(id);
    }
    return next;
}

export function SelectionProvider({ children }: { children: ReactNode }) {
    const [selecting, setSelecting] = useState(false);
    const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
    const select = useCallback(
        (programIds: readonly string[], on: boolean) =>
            setSelected(current => nextSelection(current, programIds, on)),
        []
    );
    const clear = useCallback(() => setSelected(new Set()), []);
    const value = useMemo(
        () => ({
            selecting,
            setSelecting,
            selected,
            full: selected.size >= MAX_PROGRAMS_PER_RUN,
            select,
            clear,
        }),
        [selecting, selected, select, clear]
    );
    return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useProgramSelection(): ProgramSelection {
    const value = useContext(Context);
    if (!value) throw new Error("useProgramSelection needs a SelectionProvider");
    return value;
}
