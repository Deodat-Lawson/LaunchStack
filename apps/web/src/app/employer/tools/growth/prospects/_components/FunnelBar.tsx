"use client";

import { useTranslations } from "next-intl";

import { ToolLink } from "~/components/tool-app/ToolLink";
import { cn } from "~/lib/utils";

import type { SalesStage } from "../api";
import { useGrowthFormat } from "../../_lib/format";
import { FUNNEL_STAGES, stageTone } from "../_lib/stages";

/**
 * One row whose segment widths are the counts, so it needs no legend and no
 * axis. Accent for stages in motion, ok for won, neutral for lead. Empty
 * stages keep a sliver so the sequence stays readable.
 *
 * Under each segment sits its stage name. A narrow pane has no room for
 * seven names in a row, so there they wrap as a legend instead.
 */
export function FunnelBar({
    counts,
    hrefFor,
    className,
}: {
    counts: Array<{ stage: SalesStage; count: number }>;
    hrefFor?: (stage: SalesStage) => string;
    className?: string;
}) {
    const t = useTranslations("growth.prospects.funnel");
    const ts = useTranslations("growth.prospects.stages");
    const { joinList } = useGrowthFormat();
    const byStage = new Map(counts.map(c => [c.stage, c.count]));
    const total = FUNNEL_STAGES.reduce((sum, s) => sum + (byStage.get(s) ?? 0), 0);
    return (
        <div className={className}>
            <div
                className="border-line bg-panel flex h-8 overflow-hidden rounded-md border"
                role="img"
                aria-label={joinList(
                    FUNNEL_STAGES.map(s =>
                        t("segment", { stage: ts(s), count: byStage.get(s) ?? 0 })
                    )
                )}
            >
                {FUNNEL_STAGES.map((stage, i) => {
                    const count = byStage.get(stage) ?? 0;
                    const grow = total === 0 ? 1 : Math.max(count, total * 0.035);
                    const inner = (
                        <span
                            className={cn(
                                "flex h-full items-center justify-center text-xs font-medium tabular-nums transition-colors",
                                toneFill(stage),
                                hrefFor && "hover:brightness-95"
                            )}
                        >
                            {count}
                        </span>
                    );
                    return (
                        <div
                            key={stage}
                            className={cn(
                                "min-w-0",
                                i < FUNNEL_STAGES.length - 1 && "border-line border-r"
                            )}
                            style={{ flex: `${grow} 1 0` }}
                            title={t("title", { stage: ts(stage), count })}
                        >
                            {hrefFor ? (
                                <ToolLink href={hrefFor(stage)} className="block h-full">
                                    {inner}
                                </ToolLink>
                            ) : (
                                inner
                            )}
                        </div>
                    );
                })}
            </div>
            <div className="text-ink-3 @max-lg:hidden mt-1.5 flex text-[11.5px]">
                {FUNNEL_STAGES.map(stage => {
                    const count = byStage.get(stage) ?? 0;
                    const grow = total === 0 ? 1 : Math.max(count, total * 0.035);
                    return (
                        <span
                            key={stage}
                            className="min-w-0 truncate px-0.5 text-center"
                            style={{ flex: `${grow} 1 0` }}
                        >
                            {ts(stage)}
                        </span>
                    );
                })}
            </div>
            <ol className="text-ink-3 @max-lg:flex mt-2 hidden flex-wrap gap-x-3.5 gap-y-1 text-xs">
                {FUNNEL_STAGES.map(stage => (
                    <li key={stage} className="flex items-center gap-1.5">
                        <span
                            className={cn(
                                "border-line size-2.5 rounded-[3px] border",
                                toneFill(stage)
                            )}
                            aria-hidden
                        />
                        {ts(stage)}
                        <span className="text-ink tabular-nums">{byStage.get(stage) ?? 0}</span>
                    </li>
                ))}
            </ol>
        </div>
    );
}

function toneFill(stage: SalesStage) {
    const tone = stageTone(stage);
    return cn(
        tone === "active" && "bg-brand-soft text-brand-ink",
        tone === "won" && "bg-success-soft text-success-ink",
        (tone === "quiet" || tone === "info") && "bg-panel-2 text-ink"
    );
}
