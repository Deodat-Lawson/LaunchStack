"use client";

import type { ReactNode } from "react";
import { CircleCheck } from "lucide-react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

export type StepState = "done" | "current" | "later";

export type Step = {
    key: string;
    /** "Brief", "Decide", "Plan", "Work". */
    label: string;
    /** The step's state in one or two words: "Ready", "1 of 3", "Not yet". */
    value: ReactNode;
    /** A quiet line under it: "Today 9:02 · 4 sources", "Needs your approval". */
    meta?: ReactNode;
    state: StepState;
    /** Ticks after the value, one per item: decided topics. */
    ticks?: { done: number; total: number };
};

/**
 * The week, step by step: Brief → Decide → Plan → Work, as C's day strip
 * marked today. A step that is done says so in green with a check; the
 * current one sits on the accent; later ones are quiet. Four across, two by
 * two on a phone.
 *
 * With `onSelect`, each step is a button that shows that stage below
 * (`selected` is the one shown). Without it the strip is a plain list.
 */
export function StepStrip({
    steps,
    label,
    selected,
    onSelect,
    stepNumberLabel,
    className,
}: {
    steps: Step[];
    /** The list's accessible name: "The week, step by step". */
    label: string;
    selected?: string;
    onSelect?: (key: string) => void;
    /** The accessible text for a step's number, e.g. `n => "Step " + n`. */
    stepNumberLabel?: (n: number) => string;
    className?: string;
}) {
    return (
        <ol
            aria-label={label}
            className={cn(
                "border-line bg-panel @max-sm:grid-cols-2 mt-[22px] grid grid-cols-4 overflow-hidden rounded-xl border",
                className
            )}
        >
            {steps.map((step, index) => {
                const body = (
                    <StepBody step={step} number={index + 1} numberLabel={stepNumberLabel} />
                );
                const current = step.state === "current";
                const pad =
                    "@max-sm:px-3 @max-sm:pb-3 @max-sm:pt-2.5 flex min-w-0 flex-col gap-0.5 px-4 pb-3.5 pt-3";
                return (
                    <li
                        key={step.key}
                        aria-current={current ? "step" : undefined}
                        className={cn(
                            "border-line-2 min-w-0",
                            index > 0 && "border-l",
                            index === 2 && "@max-sm:border-l-0",
                            index >= 2 && "@max-sm:border-t",
                            onSelect ? "flex" : pad,
                            !onSelect && current && "bg-brand-soft"
                        )}
                    >
                        {onSelect ? (
                            <Button
                                type="button"
                                variant="ghost"
                                aria-pressed={selected === step.key}
                                onClick={() => onSelect(step.key)}
                                className={cn(
                                    pad,
                                    // The kit button, laid out as the strip's cell: full width, top-left, no rounding.
                                    "h-auto w-full shrink items-stretch justify-start whitespace-normal rounded-none text-left font-normal focus-visible:ring-inset",
                                    current
                                        ? "bg-brand-soft hover:bg-brand-soft dark:hover:bg-brand-soft"
                                        : "hover:bg-panel-2 dark:hover:bg-panel-2",
                                    "hover:text-inherit",
                                    selected === step.key && !current && "bg-panel-2"
                                )}
                            >
                                {body}
                            </Button>
                        ) : (
                            body
                        )}
                    </li>
                );
            })}
        </ol>
    );
}

function StepBody({
    step,
    number,
    numberLabel,
}: {
    step: Step;
    number: number;
    numberLabel?: (n: number) => string;
}) {
    const current = step.state === "current";
    return (
        <>
            <span
                className={cn(
                    "flex items-center gap-1.5 text-[13px] leading-[18px]",
                    step.state === "done" && "text-success-ink",
                    current && "text-brand-ink",
                    step.state === "later" && "text-ink-3"
                )}
            >
                {step.state === "done" ? (
                    <CircleCheck aria-hidden="true" className="size-3.5 shrink-0" />
                ) : (
                    <span className="font-mono text-[12px] tabular-nums">
                        {numberLabel ? (
                            <span className="sr-only">{numberLabel(number)}</span>
                        ) : null}
                        <span aria-hidden={numberLabel ? true : undefined}>{number}</span>
                    </span>
                )}
                {step.label}
            </span>
            <span
                className={cn(
                    // 16px on a phone, as the board's two-by-two strip, so the ticks fit beside "1 of 3".
                    "@max-sm:text-[16px] @max-sm:leading-[22px] flex items-center gap-2.5 text-[20px] tabular-nums leading-7",
                    step.state === "later" ? "text-ink-3 font-medium" : "font-semibold",
                    current ? "text-brand-ink" : step.state === "done" && "text-ink"
                )}
            >
                <span className="min-w-0 truncate">{step.value}</span>
                {step.ticks ? <Ticks {...step.ticks} /> : null}
            </span>
            {step.meta ? (
                <span
                    className={cn(
                        "text-[13px] leading-[18px]",
                        current ? "text-brand-ink" : "text-ink-3"
                    )}
                >
                    {step.meta}
                </span>
            ) : null}
        </>
    );
}

/** One small bar per item: solid for done, dashed for still to do (a brief has at most three topics). */
function Ticks({ done, total }: { done: number; total: number }) {
    return (
        <span aria-hidden="true" className="inline-flex shrink-0 gap-1">
            {Array.from({ length: total }, (_, i) => (
                <i
                    key={i}
                    className={cn(
                        "h-2 w-[18px] rounded-[3px] border",
                        i < done ? "border-brand bg-brand" : "border-ink-4 border-dashed"
                    )}
                />
            ))}
        </span>
    );
}
