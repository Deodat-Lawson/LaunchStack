"use client";

import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

export interface CopyWords {
    /** The button's label. */
    copy: string;
    /** The label while the text is on the clipboard. */
    copied: string;
    /** Said to screen readers once the text is copied. */
    done: string;
    /** Shown when the clipboard refuses. */
    failed: string;
    /** The button's accessible name, when its label alone does not say what it copies. */
    name?: string;
}

/**
 * Copies a block's text: the install commands on the docs page, each code
 * block in the guide. Drawn for the dark code panel it sits on. The label
 * says "Copied" for a few seconds after a copy; nothing runs until then.
 */
export function CopyButton({
    text,
    words,
    className,
}: {
    text: string;
    words: CopyWords;
    className?: string;
}) {
    const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
    useEffect(() => {
        if (status !== "copied") return;
        const timer = setTimeout(() => setStatus("idle"), 3500);
        return () => clearTimeout(timer);
    }, [status]);

    async function copy() {
        try {
            await navigator.clipboard.writeText(text);
            setStatus("copied");
        } catch {
            setStatus("failed");
        }
    }

    return (
        <>
            <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={words.name}
                onClick={() => void copy()}
                className={cn(
                    "h-7 gap-1.5 rounded-[var(--r-sm)] border border-[var(--code-line)] px-2 text-xs font-normal text-[var(--code-ink)] hover:bg-[var(--code-bg-2)] hover:text-[var(--code-ink)]",
                    className
                )}
            >
                {status === "copied" ? (
                    <Check aria-hidden="true" className="size-[13px]" />
                ) : (
                    <Copy aria-hidden="true" className="size-[13px]" />
                )}
                {status === "copied" ? words.copied : words.copy}
            </Button>
            <span
                role="status"
                className={
                    status === "failed" ? "basis-full text-xs text-[var(--code-ink)]" : "sr-only"
                }
            >
                {status === "copied" ? words.done : status === "failed" ? words.failed : ""}
            </span>
        </>
    );
}
