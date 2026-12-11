"use client";

import { useTranslations } from "next-intl";

import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "~/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";

import type { VantageEvidenceKind } from "../../api";
import type { KindFilter as Filter } from "../../_lib/evidenceLog";

/**
 * Which kinds of evidence to show: "All 8 | Interviews 3 | Notes 2 …" as one
 * segmented row, or one menu on a phone, where the row would not fit. Only
 * the kinds on file are offered.
 */
export function KindFilter({
    value,
    onChange,
    total,
    kinds,
}: {
    value: Filter;
    onChange: (value: Filter) => void;
    /** Everything on file. */
    total: number;
    /** The kinds on file, with how many of each. */
    kinds: readonly { kind: VantageEvidenceKind; count: number }[];
}) {
    const t = useTranslations("vantage.capture.evidence");
    const label = t("kindLabel");
    const options: { value: Filter; label: string; count: number }[] = [
        { value: "all", label: t("kinds.all"), count: total },
        ...kinds.map(k => ({
            value: k.kind as Filter,
            label: t(`kinds.${k.kind}`),
            count: k.count,
        })),
    ];
    return (
        <>
            <ToggleGroup
                type="single"
                value={value}
                onValueChange={next => {
                    if (next) onChange(next as Filter);
                }}
                aria-label={label}
                className="border-line bg-surface dark:bg-surface-sunk @max-sm:hidden inline-flex max-w-full shrink justify-start gap-0.5 overflow-x-auto rounded-lg border p-0.5"
            >
                {options.map(option => (
                    <ToggleGroupItem
                        key={option.value}
                        value={option.value}
                        className="text-ink-2 hover:bg-line-2 data-[state=on]:bg-brand-soft data-[state=on]:text-brand-ink h-7 shrink-0 gap-1.5 rounded-md px-2.5 text-[13px] font-normal data-[state=on]:font-medium"
                    >
                        {option.label}
                        <span className="font-mono tabular-nums">{option.count}</span>
                    </ToggleGroupItem>
                ))}
            </ToggleGroup>
            <div className="@max-sm:block hidden w-full">
                <Select value={value} onValueChange={next => onChange(next as Filter)}>
                    <SelectTrigger aria-label={label} className="w-full data-[size=default]:h-10">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {options.map(option => (
                            <SelectItem
                                key={option.value}
                                value={option.value}
                                className="min-h-10"
                            >
                                {option.value === "all"
                                    ? t("allKinds", { count: option.count })
                                    : t("kindCount", { kind: option.label, count: option.count })}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
        </>
    );
}
