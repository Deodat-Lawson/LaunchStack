"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";

import { Button } from "~/components/ui/button";

import { nextTheme } from "./stores";

/**
 * Light or dark. Both icons are in the markup and CSS shows the right one
 * (dark: variants key off data-theme), so the first paint is right before
 * any script runs and nothing branches on the theme in JavaScript.
 */
export function ThemeToggle({ label }: { label: string }) {
    const { setTheme } = useTheme();
    return (
        <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={label}
            title={label}
            onClick={() => setTheme(nextTheme())}
        >
            <Sun aria-hidden="true" className="hidden size-[17px] dark:block" />
            <Moon aria-hidden="true" className="size-[17px] dark:hidden" />
        </Button>
    );
}
