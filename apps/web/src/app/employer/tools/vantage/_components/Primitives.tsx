"use client";

import { cn } from "~/lib/utils";

export type Tone = "neutral" | "quiet" | "brand" | "success" | "warn" | "danger";

const TONE_TEXT: Record<Tone, string> = {
    neutral: "text-ink-2",
    quiet: "text-ink-3",
    brand: "text-brand-ink",
    success: "text-success-ink",
    warn: "text-warn-ink",
    danger: "text-danger",
};

const TONE_DOT: Record<Tone, string> = {
    neutral: "bg-ink-3",
    quiet: "border-line border",
    brand: "bg-brand",
    success: "bg-success",
    warn: "bg-warn",
    danger: "bg-danger",
};

/** Status as a dot and a word; semantic colour only where the status is one. */
export function StatusWord({
    tone,
    children,
    className,
}: {
    tone: Tone;
    children: React.ReactNode;
    className?: string;
}) {
    return (
        <span
            className={cn("inline-flex items-center gap-1.5 text-xs", TONE_TEXT[tone], className)}
        >
            <span className={cn("size-[7px] shrink-0 rounded-full", TONE_DOT[tone])} />
            {children}
        </span>
    );
}

/** A labelled control in a form: sentence-case label, optional hint under it. */
export function Field({
    label,
    hint,
    htmlFor,
    children,
    className,
}: {
    label: string;
    hint?: string;
    htmlFor?: string;
    children: React.ReactNode;
    className?: string;
}) {
    return (
        <div className={cn("flex flex-col gap-1.5", className)}>
            <label htmlFor={htmlFor} className="text-ink-2 text-[12.5px] font-medium">
                {label}
            </label>
            {children}
            {hint && <p className="text-ink-3 text-[11.5px]">{hint}</p>}
        </div>
    );
}

/** The one line a screen uses to say a request failed, next to the control. */
export function FormError({ message }: { message: string | null }) {
    if (!message) return null;
    return (
        <p role="alert" className="text-danger text-[12.5px]">
            {message}
        </p>
    );
}
