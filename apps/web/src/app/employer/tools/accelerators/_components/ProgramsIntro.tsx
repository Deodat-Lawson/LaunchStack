"use client";

import {
    ArrowRight,
    ListChecks,
    Rocket,
    ScanSearch,
    Sparkles,
    type LucideIcon,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId } from "react";

import { FIT_DIMENSIONS } from "@launchstack/pipelines/accelerators/fit";

import { ToolLink } from "~/components/tool-app/ToolLink";
import { Button } from "~/components/ui/button";

import { useAccelerators } from "../_lib/context";
import { useIntro } from "../_lib/intro";
import { Notice } from "./ProgramFacts";

/** Company settings, where the profile that scores are made against is kept. */
const PROFILE_HREF = "/employer/settings#company";

/**
 * The Programs tab's first visit: what the tab is for, what a score uses and
 * costs, and the first step. It gives way to the list once the company has a
 * scored Program or the user chooses to browse; ⋯ › About brings it back.
 */
export function ProgramsIntro() {
    const t = useTranslations("accelerators.intro");
    const td = useTranslations("accelerators.dimensions");
    const tf = useTranslations("accelerators.fit");
    const format = useFormatter();
    const { home } = useAccelerators();
    const { dismiss } = useIntro();
    const howId = useId();
    const weighId = useId();
    if (!home) return null;
    const total = format.number(home.programs.length);
    const steps: { icon: LucideIcon; title: string; body: string }[] = [
        { icon: ScanSearch, title: t("steps.narrow.title"), body: t("steps.narrow.body") },
        {
            icon: Sparkles,
            title: t("steps.score.title"),
            body: t("steps.score.body", { credits: home.costs.matchPerProgram }),
        },
        { icon: ListChecks, title: t("steps.track.title"), body: t("steps.track.body") },
    ];
    const heaviest = Math.max(...FIT_DIMENSIONS.map(({ weight }) => weight));
    return (
        <div className="-mx-2 min-h-0 flex-1 overflow-y-auto px-2 pb-12 [@container(max-width:859px)]:mx-0 [@container(max-width:859px)]:overflow-visible [@container(max-width:859px)]:px-0">
            <section className="border-line space-y-5 border-b pb-8">
                <span className="bg-brand-soft text-brand-ink flex size-11 items-center justify-center rounded-xl">
                    <Rocket className="size-5" aria-hidden />
                </span>
                <div className="max-w-2xl space-y-2">
                    <h1 className="display text-ink text-3xl tracking-tight">{t("title")}</h1>
                    <p className="text-ink-2 text-base leading-relaxed">{t("lead", { total })}</p>
                </div>
                {!home.profileReady && (
                    <Notice>
                        <span>{t("profileMissing")} </span>
                        <ToolLink
                            href={PROFILE_HREF}
                            className="text-brand-ink underline underline-offset-2"
                        >
                            {t("openProfile")}
                        </ToolLink>
                    </Notice>
                )}
                <div className="flex flex-wrap items-center gap-3">
                    <Button type="button" onClick={dismiss}>
                        {t("browse", { total })}
                        <ArrowRight className="size-4" />
                    </Button>
                    <Button asChild variant="ghost">
                        <ToolLink href="/tracker">{t("tracker")}</ToolLink>
                    </Button>
                </div>
                <p className="text-ink-3 text-xs leading-relaxed">
                    {t("profileLine")}{" "}
                    <ToolLink
                        href={PROFILE_HREF}
                        className="text-brand-ink whitespace-nowrap underline-offset-2 hover:underline"
                    >
                        {t("editProfile")}
                    </ToolLink>
                </p>
            </section>

            <div className="grid grid-cols-[minmax(0,1fr)_21rem] gap-10 pt-8 [@container(max-width:859px)]:grid-cols-1 [@container(max-width:859px)]:gap-8">
                <section aria-labelledby={howId} className="space-y-4">
                    <h2 id={howId} className="text-ink text-sm font-semibold">
                        {t("howTitle")}
                    </h2>
                    <ol className="space-y-5">
                        {steps.map(({ icon: Icon, title, body }, index) => (
                            <li key={title} className="flex gap-4">
                                <span className="border-line bg-panel text-ink-2 flex size-9 shrink-0 items-center justify-center rounded-lg border">
                                    <Icon className="size-4" aria-hidden />
                                </span>
                                <div className="min-w-0 space-y-0.5 pt-0.5">
                                    <h3 className="text-ink text-sm font-medium">
                                        <span className="text-ink-3 mr-1.5 tabular-nums">
                                            {format.number(index + 1)}
                                        </span>
                                        {title}
                                    </h3>
                                    <p className="text-ink-2 text-sm leading-relaxed">{body}</p>
                                </div>
                            </li>
                        ))}
                    </ol>
                </section>
                <section
                    aria-labelledby={weighId}
                    className="border-line bg-panel space-y-3 self-start rounded-xl border p-4"
                >
                    <div className="space-y-0.5">
                        <h2 id={weighId} className="text-ink text-sm font-semibold">
                            {t("weighTitle")}
                        </h2>
                        <p className="text-ink-3 text-xs leading-relaxed">{t("weighBody")}</p>
                    </div>
                    <ul className="space-y-2">
                        {FIT_DIMENSIONS.map(({ key, weight }) => (
                            <li key={key} className="flex items-center gap-3 text-xs">
                                <span className="text-ink-2 min-w-0 flex-1 leading-snug">
                                    {td(`names.${key}`)}
                                </span>
                                <span
                                    aria-hidden
                                    className="bg-line h-1.5 w-16 overflow-hidden rounded-full"
                                >
                                    <span
                                        className="bg-brand block h-full rounded-full"
                                        style={{ width: `${(weight / heaviest) * 100}%` }}
                                    />
                                </span>
                                <span className="text-ink w-9 text-right tabular-nums">
                                    {format.number(weight / 100, { style: "percent" })}
                                </span>
                            </li>
                        ))}
                    </ul>
                    <p className="border-line text-ink-3 border-t pt-3 text-xs leading-relaxed">
                        {tf("disclaimer")}
                    </p>
                </section>
            </div>
        </div>
    );
}
