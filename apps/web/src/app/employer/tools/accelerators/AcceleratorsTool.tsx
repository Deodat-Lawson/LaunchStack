"use client";

import { Info, ListChecks, Loader2, Rocket, ShieldAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import {
    ToolFrame,
    ToolMark,
    ToolNotFound,
    type ToolNavGroup,
} from "~/components/tool-app/ToolFrame";
import {
    ToolNavProvider,
    useToolPathname,
    useToolRouter,
    type ToolHost,
} from "~/components/tool-app/nav";
import { Button } from "~/components/ui/button";
import { useErrorText } from "~/lib/tools/errorText";

import { Notice } from "./_components/ProgramFacts";
import { RunStatus } from "./_components/RunStatus";
import { AcceleratorsProvider, runIsLive, useAccelerators } from "./_lib/context";
import { IntroProvider, useIntro } from "./_lib/intro";
import { ACCELERATORS_ROOTS, acceleratorsScreenFor } from "./_lib/screens";
import { ProgramScreen } from "./_screens/ProgramScreen";
import { ProgramsScreen } from "./_screens/ProgramsScreen";
import { TrackerScreen } from "./_screens/TrackerScreen";
import { SelectionProvider } from "./_lib/selection";
import { TrackerProvider } from "./_lib/tracker";

export function AcceleratorsTool({ host }: { host?: ToolHost }) {
    return (
        <div className="h-full min-h-0 w-full [container-type:size]">
            <ToolNavProvider
                toolId="accelerators"
                roots={ACCELERATORS_ROOTS}
                home="/programs"
                host={host}
            >
                <AcceleratorsProvider storageScope={host?.storageScope}>
                    <IntroProvider storageScope={host?.storageScope}>
                        <AcceleratorsFrame />
                    </IntroProvider>
                </AcceleratorsProvider>
            </ToolNavProvider>
        </div>
    );
}

function AcceleratorsFrame() {
    const t = useTranslations("accelerators");
    const tName = useTranslations("tools.registry.accelerators");
    const errorText = useErrorText();
    const path = useToolPathname();
    const { home, loading, denied, error, refresh, activeRun } = useAccelerators();
    const intro = useIntro();
    const router = useToolRouter();
    const groups: ToolNavGroup[] = [
        {
            id: "accelerators",
            items: [
                { to: "/programs", label: t("tool.programs"), icon: Rocket },
                { to: "/tracker", label: t("tool.tracker"), icon: ListChecks },
            ],
        },
    ];
    const screen = acceleratorsScreenFor(path);
    // Every screen scrolls as one page in the frame's scroller, so the frame's
    // per-visit restore brings Back to the same place; a Program pins its topic
    // bar and fit column with sticky positioning rather than a scroll box of its own.
    return (
        <ToolFrame
            title={tName("name")}
            mark={<ToolMark icon={Rocket} />}
            groups={groups}
            about={t("tool.about")}
            menu={
                home && home.programs.length > 0 && !intro.visible
                    ? [
                          {
                              id: "intro",
                              label: t("intro.show"),
                              icon: Info,
                              onSelect: () => {
                                  intro.show();
                                  router.push("/programs");
                              },
                          },
                      ]
                    : undefined
            }
            contentClassName="mx-auto w-full max-w-5xl"
            status={
                !denied && runIsLive(activeRun) ? (
                    <span
                        role="status"
                        className="text-brand inline-flex items-center gap-2 px-2 text-xs"
                    >
                        <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
                        <span className="@max-sm:sr-only">
                            {t("run.programs", { count: activeRun?.programs ?? 0 })}
                        </span>
                    </span>
                ) : undefined
            }
        >
            {denied ? (
                <section className="mx-auto flex max-w-xl flex-col items-start gap-4 py-10">
                    <ShieldAlert className="text-ink-3 size-9" />
                    <h1 className="display text-ink text-xl">{t("common.accessTitle")}</h1>
                    <p className="text-ink-2 text-sm leading-relaxed">{t("common.accessBody")}</p>
                    {error != null && (
                        <p role="alert" className="text-danger text-sm">
                            {errorText(error, t("errors.noAccess"))}
                        </p>
                    )}
                    <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                            void refresh().catch(() => undefined);
                        }}
                    >
                        {t("common.retry")}
                    </Button>
                </section>
            ) : loading && !home ? (
                <p role="status" className="text-ink-3 flex items-center gap-2 py-8 text-sm">
                    <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
                    {t("common.loading")}
                </p>
            ) : (
                <div className="space-y-6">
                    {error != null && (
                        <Notice danger>
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <span>{errorText(error, t("common.loadFailed"))}</span>
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => {
                                        void refresh().catch(() => undefined);
                                    }}
                                >
                                    {t("common.retry")}
                                </Button>
                            </div>
                        </Notice>
                    )}
                    {home && (
                        <TrackerProvider>
                            <SelectionProvider>
                                {!home.canEdit && <Notice>{t("common.readOnly")}</Notice>}
                                <RunStatus
                                    key={`${activeRun?.id}:${activeRun?.status === "cancelled"}`}
                                />
                                {screen.kind === "programs" ? (
                                    <ProgramsScreen />
                                ) : screen.kind === "program" ? (
                                    <ProgramScreen key={screen.id} id={screen.id} />
                                ) : screen.kind === "tracker" ? (
                                    <TrackerScreen />
                                ) : (
                                    <ToolNotFound home="/programs" homeLabel={t("tool.programs")} />
                                )}
                            </SelectionProvider>
                        </TrackerProvider>
                    )}
                </div>
            )}
        </ToolFrame>
    );
}
