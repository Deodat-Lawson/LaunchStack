"use client";

import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import styles from "./blocks.module.css";

/** The two commands that install a server, as docs/self-hosting.md on main gives them. */
export const INSTALL_COMMANDS = [
    "curl -fsSL https://raw.githubusercontent.com/Deodat-Lawson/LaunchStack/main/deploy/install.sh | bash",
    "launchstack setup",
] as const;

/** The block's words (catalogue: site.install). */
export interface InstallLabels {
    /** The block's accessible name ("Install commands"). */
    label: string;
    /** Where they run ("On your server"). */
    where: string;
    copy: string;
    copied: string;
    copyFailed: string;
}

/** How long "Copied." stays before the bar is quiet again. */
const SAID_MS = 2400;

/**
 * The install commands as a terminal block with a Copy button. The result is
 * said beside the button (and announced): "Copied.", or, when the browser
 * will not copy, how to do it by hand. The commands stay selectable either way.
 */
export function InstallCommands({ labels }: { labels: InstallLabels }) {
    const [said, setSaid] = useState<"" | "copied" | "failed">("");
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(timer.current), []);

    async function copy() {
        clearTimeout(timer.current);
        try {
            await navigator.clipboard.writeText(INSTALL_COMMANDS.join("\n"));
            setSaid("copied");
            timer.current = setTimeout(() => setSaid(""), SAID_MS);
        } catch {
            setSaid("failed");
        }
    }

    return (
        <div className={styles.code} role="group" aria-label={labels.label}>
            <div className={styles.codeBar}>
                <span>{labels.where}</span>
                <span className="inline-flex flex-wrap items-center gap-3">
                    <span className={styles.copied} role="status">
                        {said === "copied"
                            ? labels.copied
                            : said === "failed"
                              ? labels.copyFailed
                              : ""}
                    </span>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={cn(
                            styles.copy,
                            "h-7 gap-1.5 px-2 text-xs font-normal text-[color:var(--code-ink)] hover:bg-[color:var(--code-bg-2)] hover:text-[color:var(--code-ink)]"
                        )}
                        onClick={() => void copy()}
                    >
                        <Copy aria-hidden="true" className="size-[13px]" />
                        {labels.copy}
                    </Button>
                </span>
            </div>
            <pre tabIndex={0}>
                <code>
                    {INSTALL_COMMANDS.map((command, i) => (
                        <span key={command}>
                            {i > 0 ? "\n" : null}
                            <span className={styles.prompt} aria-hidden="true">
                                ${" "}
                            </span>
                            {command}
                        </span>
                    ))}
                </code>
            </pre>
        </div>
    );
}
