import { type Config } from "tailwindcss";

// Every colour resolves through the design tokens
// (@launchstack/design-tokens/tokens.css), with the same names as apps/web
// (bg-panel, text-ink-2, border-line, bg-brand, text-danger…), so the kit in
// src/components/ui reads the same in both apps. The relative-colour wrapper
// lets Tailwind's `/opacity` modifiers compose with var()-backed colours:
// bg-panel/30 → oklch(from var(--panel) l c h / 0.3).
const token = (name: string) => `oklch(from var(--${name}) l c h / <alpha-value>)`;

export default {
    content: ["./src/**/*.{ts,tsx}"],
    // next-themes stamps data-theme on <html>; every `dark:` variant keys off it.
    darkMode: ["selector", '[data-theme="dark"]'],
    theme: {
        extend: {
            fontFamily: {
                sans: ["var(--font-sans)"],
                serif: ["var(--font-serif)"],
                mono: ["var(--font-mono)"],
            },
            borderRadius: {
                lg: "var(--r-md)",
                md: "calc(var(--r-md) - 2px)",
                sm: "calc(var(--r-md) - 4px)",
            },
            boxShadow: {
                1: "var(--shadow-1)",
                2: "var(--shadow-2)",
                3: "var(--shadow-3)",
            },
            zIndex: {
                sticky: "var(--z-sticky)",
                nav: "var(--z-nav)",
                dropdown: "var(--z-dropdown)",
                overlay: "var(--z-overlay)",
                modal: "var(--z-modal)",
                toast: "var(--z-toast)",
                tooltip: "var(--z-tooltip)",
            },
            colors: {
                surface: {
                    DEFAULT: token("bg"),
                    2: token("bg-2"),
                    sunk: token("bg-sunk"),
                },
                panel: {
                    DEFAULT: token("panel"),
                    2: token("panel-2"),
                },
                ink: {
                    DEFAULT: token("ink"),
                    2: token("ink-2"),
                    3: token("ink-3"),
                    4: token("ink-4"),
                },
                line: {
                    DEFAULT: token("line"),
                    2: token("line-2"),
                },
                brand: {
                    DEFAULT: token("accent"),
                    hi: token("accent-2"),
                    deep: token("accent-deep"),
                    // Pre-mixed translucent tokens: no alpha modifier.
                    glow: "var(--accent-glow)",
                    soft: token("accent-soft"),
                    ink: token("accent-ink"),
                    fg: token("accent-fg"),
                },
                success: {
                    DEFAULT: token("success"),
                    soft: token("success-soft"),
                    ink: token("success-ink"),
                },
                danger: {
                    DEFAULT: token("danger"),
                    fg: token("danger-fg"),
                    soft: token("danger-soft"),
                    ink: token("danger-ink"),
                },
                warn: {
                    DEFAULT: token("warn"),
                    soft: token("warn-soft"),
                    ink: token("warn-ink"),
                },
                info: {
                    DEFAULT: token("info"),
                    soft: token("info-soft"),
                    ink: token("info-ink"),
                },
                scrim: "var(--scrim)",
            },
        },
    },
    plugins: [],
} satisfies Config;
