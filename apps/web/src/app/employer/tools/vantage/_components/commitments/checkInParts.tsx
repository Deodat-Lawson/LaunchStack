"use client";

import { useTranslations } from "next-intl";

import { Textarea } from "~/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";

import type { VantageCommitmentStatus } from "../../api";

/** How a promise can end. Reopen is its own button, never one of these. */
export type Settle = Exclude<VantageCommitmentStatus, "open">;
export const SETTLES: readonly Settle[] = ["done", "missed", "dropped"];

/**
 * Done / Missed / Dropped as one segmented control: radios, so a screen
 * reader hears one choice out of three. Clicking the chosen one again keeps
 * it (Radix would clear it). On a phone it takes the full width at 40px.
 */
export function SettleChoice({
    value,
    onChange,
    labelledBy,
    disabled,
    className,
}: {
    value: Settle | null;
    onChange: (value: Settle) => void;
    /** The question it answers ("Did … happen?"), which names the group. */
    labelledBy: string;
    disabled?: boolean;
    className?: string;
}) {
    const t = useTranslations("vantage.checkIn");
    return (
        <ToggleGroup
            type="single"
            value={value ?? ""}
            onValueChange={next => {
                if (next) onChange(next as Settle);
            }}
            aria-labelledby={labelledBy}
            disabled={disabled}
            className={cn(
                "border-line bg-panel dark:bg-line/30 @max-sm:flex @max-sm:w-full inline-flex shrink-0 justify-start gap-0.5 rounded-lg border p-0.5",
                className
            )}
        >
            {SETTLES.map(s => (
                <ToggleGroupItem
                    key={s}
                    value={s}
                    className="text-ink-2 data-[state=on]:bg-brand-soft data-[state=on]:text-brand-ink @max-sm:h-10 @max-sm:flex-1 h-7 px-3 text-[13px] font-normal data-[state=on]:font-medium"
                >
                    {t(`status.${s}`)}
                </ToggleGroupItem>
            ))}
        </ToggleGroup>
    );
}

/** "What was learned": the outcome in the founder's words, which every check-in needs. */
export function OutcomeField({
    id,
    status,
    value,
    onChange,
    disabled,
}: {
    id: string;
    status: Settle | null;
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
}) {
    const t = useTranslations("vantage.checkIn");
    return (
        <div className="flex max-w-[640px] flex-col gap-1.5">
            <label htmlFor={id} className="text-ink text-[13px] font-medium leading-[18px]">
                {t("learnedLabel")}
            </label>
            <Textarea
                id={id}
                value={value}
                onChange={e => onChange(e.target.value)}
                placeholder={status ? t(`placeholder.${status}`) : undefined}
                disabled={disabled}
                rows={2}
                className="min-h-[60px] text-[14px] leading-[21px]"
            />
        </div>
    );
}
