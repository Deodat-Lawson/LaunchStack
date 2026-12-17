"use client";

import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";

import { Button } from "~/components/ui/button";

export interface CopyWords {
    /** The button's label. */
    copy: string;
    /** Said beside the button once the code is on the clipboard. */
    copied: string;
    /** Said instead when the browser will not copy. */
    failed: string;
    /** The button's accessible name, saying which code it copies. */
    name: string;
}

/** How long "Copied." stays before the bar is quiet again. */
const SAID_MS = 2400;

/**
 * Copies one of the guide's code blocks. It behaves like the shared install
 * commands block (src/site/blocks/InstallCommands.tsx) on the docs page: the
 * result is said beside the button, and announced; nothing runs until a copy.
 */
export function CopyButton({ text, words }: { text: string; words: CopyWords }) {
    const [said, setSaid] = useState<"" | "copied" | "failed">("");
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(timer.current), []);

    async function copy() {
        clearTimeout(timer.current);
        try {
            await navigator.clipboard.writeText(text);
            setSaid("copied");
            timer.current = setTimeout(() => setSaid(""), SAID_MS);
        } catch {
            setSaid("failed");
        }
    }

    return (
        <span className="inline-flex flex-wrap items-center gap-3">
            <span role="status" className="text-[color:var(--code-ink-muted)]">
                {said === "copied" ? words.copied : said === "failed" ? words.failed : ""}
            </span>
            <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={words.name}
                onClick={() => void copy()}
                className="h-7 gap-1.5 rounded-[var(--r-sm)] border border-[var(--code-line)] px-2 text-xs font-normal text-[color:var(--code-ink)] hover:bg-[color:var(--code-bg-2)] hover:text-[color:var(--code-ink)]"
            >
                <Copy aria-hidden="true" className="size-[13px]" />
                {words.copy}
            </Button>
        </span>
    );
}
