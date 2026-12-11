"use client";

/**
 * The pieces Context draws its sections, lists and forms with, on top of the
 * shared look (../look/parts): a main-column section with its one-line
 * reason, the side column's document rows, the solid form card, and the kit
 * checkbox and switch at C's target sizes (24px, 40px on a phone) while
 * still drawing a 16px box and a 40×24 track.
 */

import { forwardRef, type ComponentProps, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";

import { linkClass } from "../look/parts";

/** C's small outline button (Save, New topic, Set your role): 13px, on the panel; 40px tall on a phone. */
export const outlineSm = "border-line bg-panel @max-sm:h-10 text-[13px]";
/** C's small quiet button (Edit, Close, Cancel): 13px in ink-2; 40px tall on a phone. */
export const ghostSm = "text-ink-2 @max-sm:h-10 text-[13px]";

/**
 * The kit select trigger, full width, 40px tall on a phone, its value cut
 * short with an ellipsis instead of pushing the chevron out of a narrow
 * column (the kit's own `*:data-[slot=select-value]` truncation is not built
 * by this Tailwind).
 */
export const selectTrigger =
    "@max-sm:data-[size=default]:h-10 w-full [&>[data-slot=select-value]]:min-w-0 [&>[data-slot=select-value]]:truncate";

/**
 * A scrolling list of CheckRows. The padding, taken back by the negative
 * margin, keeps each box's focus ring inside the scroll box, which would
 * otherwise cut it off along the edges.
 */
export const checkList =
    "-mx-2 -mb-1 mt-0.5 max-h-64 space-y-0.5 overflow-auto px-2 py-1 @max-sm:-mx-4 @max-sm:max-h-80 @max-sm:px-4";

/** One item per line, trimmed, blank lines dropped. */
export function lines(text: string): string[] {
    return text
        .split("\n")
        .map(line => line.trim())
        .filter(Boolean);
}

export function sameIds(a: string[], b: string[]) {
    return a.length === b.length && a.every(id => b.includes(id));
}

/** A main-column section: its 16px title, the reason under it, and one action on the right. */
export function ContextSection({
    id,
    title,
    sub,
    action,
    children,
}: {
    id: string;
    title: ReactNode;
    sub?: ReactNode;
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <section aria-labelledby={id}>
            <div className="flex items-baseline justify-between gap-3">
                <div className="min-w-0">
                    <h2 id={id} className="text-ink text-[16px] font-semibold leading-[22px]">
                        {title}
                    </h2>
                    {sub ? (
                        <p className="text-ink-3 mt-0.5 text-[13px] leading-[19px]">{sub}</p>
                    ) : null}
                </div>
                {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
            </div>
            {children}
        </section>
    );
}

/** The side column's document list: a rule on top, one row per document. */
export function DocList({ children }: { children: ReactNode }) {
    return <ul className="border-line mt-2.5 border-t">{children}</ul>;
}

/**
 * A document: its icon, title, what it is for, its pinned version and an
 * action. `muted` draws the title quieter, for a line that stands in for a
 * document (one this viewer cannot open).
 */
export function DocRow({
    icon,
    title,
    label,
    version,
    action,
    muted = false,
}: {
    icon: ReactNode;
    title: string;
    label: string;
    version?: string | null;
    action?: ReactNode;
    muted?: boolean;
}) {
    return (
        <li className="border-line-2 grid grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-2.5 border-b py-[9px]">
            <span className="text-ink-3 mt-[3px] inline-flex [&_svg]:size-3.5" aria-hidden="true">
                {icon}
            </span>
            <div className="min-w-0">
                <p
                    className={cn(
                        "break-words text-[13px] leading-[19px]",
                        muted ? "text-ink-2" : "text-ink"
                    )}
                >
                    {title}
                </p>
                <p className="text-ink-3 text-[12px] leading-[17px]">{label}</p>
            </div>
            {version || action ? (
                <div className="flex items-start gap-1">
                    {version ? (
                        <span
                            title={version}
                            className="text-ink-3 max-w-20 truncate font-mono text-[12px] tabular-nums leading-[19px]"
                        >
                            {version}
                        </span>
                    ) : null}
                    {action}
                </div>
            ) : null}
        </li>
    );
}

/** The solid card a form opens in, in place of what it changes. */
export function FormCard({
    label,
    children,
    className,
}: {
    label: string;
    children: ReactNode;
    className?: string;
}) {
    return (
        <div
            role="group"
            aria-label={label}
            className={cn(
                "border-line bg-panel space-y-3 rounded-xl border px-[18px] py-4",
                className
            )}
        >
            {children}
        </div>
    );
}

/** Before the first one of something: a solid outline, one sentence, at most one action. */
export function QuietEmpty({ children, className }: { children: ReactNode; className?: string }) {
    return (
        <div
            className={cn(
                "border-line text-ink-2 mt-3 rounded-xl border px-4 py-3.5 text-[14px] leading-[21px]",
                className
            )}
        >
            {children}
        </div>
    );
}

/** A label (13px), its control, and a quiet hint (12px). */
export function Field({
    htmlFor,
    label,
    hint,
    hintId,
    children,
    className,
}: {
    htmlFor: string;
    label: ReactNode;
    hint?: ReactNode;
    hintId?: string;
    children: ReactNode;
    className?: string;
}) {
    return (
        <div className={cn("min-w-0 space-y-1.5", className)}>
            <Label htmlFor={htmlFor} className="text-ink text-[13px] font-medium leading-[18px]">
                {label}
            </Label>
            {children}
            {hint ? (
                <p id={hintId} className="text-ink-3 text-[12px] leading-[17px]">
                    {hint}
                </p>
            ) : null}
        </div>
    );
}

/**
 * The kit checkbox with a 24px target (40px on a phone): the box itself
 * stays 16px, drawn inside a transparent border.
 */
export function TargetCheckbox({ className, ...props }: ComponentProps<typeof Checkbox>) {
    return (
        <Checkbox
            {...props}
            className={cn(
                "size-6 rounded-[7px] border-4 border-transparent bg-clip-padding shadow-[inset_0_0_0_1px_var(--ink-4)]",
                "data-[state=checked]:border-transparent data-[state=checked]:shadow-none",
                "@max-sm:size-10 @max-sm:rounded-[15px] @max-sm:border-[12px]",
                // On a phone the wide border would fill with the focus colour;
                // a thin ring 2px off the box shows focus instead.
                "@max-sm:focus-visible:border-transparent @max-sm:focus-visible:ring-0 @max-sm:focus-visible:outline @max-sm:focus-visible:outline-2 @max-sm:focus-visible:outline-offset-[-10px] @max-sm:focus-visible:outline-brand",
                className
            )}
        />
    );
}

/** A checkbox and its words on one row, the whole row a target. */
export function CheckRow({
    label,
    checked,
    disabled,
    onCheckedChange,
    className,
}: {
    label: ReactNode;
    checked: boolean;
    disabled?: boolean;
    onCheckedChange: (checked: boolean) => void;
    className?: string;
}) {
    return (
        <Label
            className={cn(
                "text-ink @max-sm:-ml-3 -ml-1 flex min-h-6 items-start gap-1 text-[13px] font-normal leading-[19px]",
                className
            )}
        >
            <TargetCheckbox
                checked={checked}
                disabled={disabled}
                onCheckedChange={value => onCheckedChange(value === true)}
            />
            {/* The first line sits level with the box, however tall the target. */}
            <span className="@max-sm:py-[10.5px] min-w-0 break-words py-[2.5px]">{label}</span>
        </Label>
    );
}

/**
 * The kit switch at C's size: a 40×24 track with a 20px thumb, the off
 * track in ink-4 so it clears 3:1. On a phone the target grows to 40px
 * tall while the track stays 24px.
 */
export function AgentSwitch({ className, ...props }: ComponentProps<typeof Switch>) {
    return (
        <Switch
            {...props}
            className={cn(
                "data-[state=unchecked]:bg-ink-4 dark:data-[state=unchecked]:bg-ink-4 h-6 w-10 p-px",
                "[&>span]:size-5 [&>span]:shadow-sm [&[data-state=checked]>span]:translate-x-4",
                // C draws the thumb white in both themes; the kit's goes dark when on in dark.
                "dark:[&>span]:!bg-ink",
                "@max-sm:h-10 @max-sm:border-x-0 @max-sm:border-y-8 @max-sm:bg-clip-padding @max-sm:px-0.5",
                className
            )}
        />
    );
}

/** A text action in the accent ("Change", "Star a document"): the kit's link button, C's size. */
export const TextAction = forwardRef<HTMLButtonElement, ComponentProps<typeof Button>>(
    function TextAction({ className, ...props }, ref) {
        return (
            <Button
                ref={ref}
                type="button"
                variant="link"
                {...props}
                className={cn(
                    linkClass,
                    "@max-sm:min-h-10 @max-sm:min-w-10 h-auto rounded-sm p-0 has-[>svg]:px-0",
                    className
                )}
            />
        );
    }
);
