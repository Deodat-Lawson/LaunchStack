"use client";

import type { ReactNode } from "react";
import { Lock, Users } from "lucide-react";
import { useTranslations } from "next-intl";

import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";

/**
 * A dialog sits in a portal, outside the tab's size container, so the
 * container variants (`@max-sm:`) never reach it. On a phone-sized window its
 * fields and buttons still need a 40px target: these go by the window.
 */
export const DIALOG_FIELD = "max-[519px]:h-10";
export const DIALOG_SELECT = "max-[519px]:data-[size=default]:h-10";

/**
 * A form field in the capture dialogs (evidence, commitments, metrics): a
 * 13px label over its control and a 12px hint under it, so nothing in a
 * dialog drops under 12px.
 */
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
    children: ReactNode;
    className?: string;
}) {
    return (
        <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
            <label htmlFor={htmlFor} className="text-ink-2 text-[13px] font-medium leading-[18px]">
                {label}
            </label>
            {children}
            {hint ? <p className="text-ink-3 text-[12px] leading-[17px]">{hint}</p> : null}
        </div>
    );
}

/**
 * The one line a dialog uses to say a request failed, or a field was refused,
 * next to the control. `id` lets that field name it (`aria-describedby`).
 */
export function FormError({ message, id }: { message: string | null; id?: string }) {
    if (!message) return null;
    return (
        <p id={id} role="alert" className="text-danger-ink text-[13px] leading-[19px]">
            {message}
        </p>
    );
}

/**
 * Private or shared, in words: two radios in one segmented control, named by
 * the line that says who a shared one is visible to. It replaces a 32×18
 * switch, too small a target; the items are 28px, 40px on a phone-sized
 * window (the dialog is in a portal, so it goes by the window).
 */
export function SharedChoice({
    shared,
    onChange,
    labelledBy,
    disabled,
}: {
    shared: boolean;
    onChange: (shared: boolean) => void;
    labelledBy: string;
    disabled?: boolean;
}) {
    const t = useTranslations("vantage.capture.visibility");
    return (
        <ToggleGroup
            type="single"
            value={shared ? "shared" : "private"}
            onValueChange={next => {
                // Radix clears the value when the chosen item is clicked again; keep it.
                if (next) onChange(next === "shared");
            }}
            aria-labelledby={labelledBy}
            disabled={disabled}
            className="border-line bg-panel dark:bg-line/30 inline-flex shrink-0 justify-start gap-0.5 rounded-lg border p-0.5 max-[519px]:flex max-[519px]:w-full"
        >
            {(["private", "shared"] as const).map(value => (
                <ToggleGroupItem
                    key={value}
                    value={value}
                    className="text-ink-2 data-[state=on]:bg-brand-soft data-[state=on]:text-brand-ink h-7 gap-1.5 px-3 text-[13px] font-normal data-[state=on]:font-medium max-[519px]:h-10 max-[519px]:flex-1 [&_svg]:size-3.5"
                >
                    {value === "shared" ? (
                        <Users aria-hidden="true" />
                    ) : (
                        <Lock aria-hidden="true" />
                    )}
                    {t(value)}
                </ToggleGroupItem>
            ))}
        </ToggleGroup>
    );
}
