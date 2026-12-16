"use client";

import { ArrowLeft, ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { useToolSearchParams } from "~/components/tool-app/nav";
import { ToolNotFound } from "~/components/tool-app/ToolFrame";
import { ToolLink } from "~/components/tool-app/ToolLink";
import { Button } from "~/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { cn } from "~/lib/utils";

import { FitPanel } from "../_components/FitPanel";
import {
    ApplyingTab,
    DealTab,
    OverviewTab,
    ProgramHero,
} from "../_components/ProgramDetailsSections";
import { FitStatus } from "../_components/ProgramFacts";
import { ProgramPager } from "../_components/ProgramPager";
import { SimilarCompanies } from "../_components/SimilarCompanies";
import { TrackerControls } from "../_components/TrackerControls";
import { useAccelerators } from "../_lib/context";
import { publishedValue } from "../_lib/details";
import { useTracker } from "../_lib/tracker";
import { nextDeadline } from "../_lib/vision-filters";

/** Space between the pinned topic bar and what sits under it. */
const GAP_PX = 24;

/**
 * Read top to bottom: who the Program is and its four deciding facts, then
 * details by topic, with fit and your application beside them.
 *
 * The page scrolls as one, in the tab's own scroller; structure comes from
 * what stays pinned while it does, not from a box that scrolls on its own:
 * - The topic bar sticks to the top of the tab. Once the header has scrolled
 *   away, the bar also names the Program and keeps the application portal
 *   within reach.
 * - The fit and application column sticks beside the topic while it fits in
 *   the tab; taller than that, it scrolls with the page like everything else.
 * In a tab narrower than 860px the column stacks under the topic.
 */
export function ProgramScreen({ id }: { id: string }) {
    const t = useTranslations("accelerators");
    const searchParams = useToolSearchParams();
    const query = searchParams.toString();
    const programsHref = query ? `/programs?${query}` : "/programs";
    const { home } = useAccelerators();
    const { opportunities } = useTracker();
    const [tab, setTab] = useState("overview");
    const view = home?.programs.find(item => item.program.id === id);

    const titleRef = useRef<HTMLDivElement | null>(null);
    const barStartRef = useRef<HTMLDivElement | null>(null);
    const barRef = useRef<HTMLDivElement | null>(null);
    const railRef = useRef<HTMLElement | null>(null);
    /** The header's title row is out of sight under the bar. */
    const [condensed, setCondensed] = useState(false);
    const [barHeight, setBarHeight] = useState(0);
    /** The tab's visible height: any topic, however short, can start right under the bar. */
    const [viewHeight, setViewHeight] = useState(0);
    /** Whether the column fits in the tab below the bar, and so can stay pinned. */
    const [railPinned, setRailPinned] = useState(true);
    const found = view !== undefined;

    useEffect(() => {
        const title = titleRef.current;
        const bar = barRef.current;
        const rail = railRef.current;
        const scroller = bar?.closest<HTMLElement>("[data-tool-scroller]");
        if (!title || !bar || !rail || !scroller) return;
        const measure = () => {
            const height = bar.offsetHeight;
            setBarHeight(height);
            setViewHeight(scroller.clientHeight);
            setRailPinned(rail.offsetHeight + height + GAP_PX * 2 <= scroller.clientHeight);
        };
        measure();
        const resize = new ResizeObserver(measure);
        resize.observe(bar);
        resize.observe(rail);
        resize.observe(scroller);
        const seen = new IntersectionObserver(
            ([entry]) => setCondensed(entry ? !entry.isIntersecting : false),
            { root: scroller, rootMargin: `-${bar.offsetHeight}px 0px 0px 0px` }
        );
        seen.observe(title);
        return () => {
            resize.disconnect();
            seen.disconnect();
        };
    }, [found]);

    if (!home || !view) return <ToolNotFound home={programsHref} homeLabel={t("tool.programs")} />;
    const program = view.program;
    const details = home.details[program.id];
    const applicationUrl = publishedValue(details?.contact.applicationUrl);
    const today = new Date().toISOString().slice(0, 10);
    const tracked = (opportunities ?? [])
        .filter(item => item.programId === program.id)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];

    /** `reveal` brings the topic up under the bar even from the header (the key facts' deal link). */
    const openTopic = (next: string, reveal = false) => {
        setTab(next);
        // Scrolled into a topic, the next one opens at its top, right under the bar.
        const start = barStartRef.current;
        const scroller = start?.closest<HTMLElement>("[data-tool-scroller]");
        if (!start || !scroller) return;
        const above = start.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        if (above < 0 || reveal) scroller.scrollTop += above;
    };

    return (
        <Tabs
            value={tab}
            onValueChange={next => openTopic(next)}
            className="gap-0"
            style={
                {
                    "--program-bar": `${barHeight}px`,
                    "--program-view": `${viewHeight}px`,
                } as CSSProperties
            }
        >
            <div className="space-y-4">
                <div className="flex items-center justify-between gap-4">
                    <Button asChild variant="ghost" size="sm" className="-ml-2">
                        <ToolLink href={programsHref}>
                            <ArrowLeft className="size-3.5" />
                            {t("common.backPrograms")}
                        </ToolLink>
                    </Button>
                    <ProgramPager id={program.id} />
                </div>
                <div ref={titleRef}>
                    <ProgramHero
                        view={view}
                        details={details}
                        deadline={nextDeadline(program, home.details, today)}
                        today={today}
                        tracked={tracked}
                        mobileScore={<FitStatus view={view} ring />}
                        onReadDeal={() => openTopic("deal", true)}
                    />
                </div>
            </div>

            <div ref={barStartRef} aria-hidden className="mt-6" />
            <div
                ref={barRef}
                data-condensed={condensed}
                className="bg-surface/95 border-line @max-md:-mx-4 @max-md:px-4 group sticky top-0 z-10 -mx-8 flex items-end border-b px-8 pt-2 backdrop-blur"
            >
                {/* The header's h1 names the page; this repeats it for the eye only. */}
                <p
                    aria-hidden
                    className="text-ink max-w-0 shrink-0 truncate pb-2.5 pt-1.5 text-sm font-semibold opacity-0 transition-[max-width,margin,opacity] duration-200 group-data-[condensed=true]:mr-6 group-data-[condensed=true]:max-w-64 group-data-[condensed=true]:opacity-100 motion-reduce:transition-none [@container(max-width:859px)]:hidden"
                >
                    {program.name}
                </p>
                <TabsList variant="line" className="min-w-0 flex-1 border-b-0">
                    <TabsTrigger value="overview">{t("program.tabs.overview")}</TabsTrigger>
                    <TabsTrigger value="deal">{t("program.tabs.deal")}</TabsTrigger>
                    <TabsTrigger value="applying">{t("program.tabs.applying")}</TabsTrigger>
                    <TabsTrigger value="similar">{t("program.tabs.similar")}</TabsTrigger>
                </TabsList>
                {/* Out of the layout and the tab order until the header's own button has scrolled away. */}
                {applicationUrl && (
                    <Button
                        asChild
                        size="sm"
                        className="group-data-[condensed=true]:animate-in group-data-[condensed=true]:fade-in-0 mb-1.5 ml-4 hidden shrink-0 group-data-[condensed=true]:inline-flex"
                    >
                        <a href={applicationUrl} target="_blank" rel="noopener noreferrer">
                            <span className="@max-sm:sr-only">{t("common.portal")}</span>
                            <ExternalLink className="size-3.5" />
                        </a>
                    </Button>
                )}
            </div>

            <div className="grid min-h-[calc(var(--program-view)-var(--program-bar))] grid-cols-[minmax(0,1fr)_18rem] items-start gap-10 pt-6 [@container(max-width:859px)]:grid-cols-1">
                <div className="min-w-0">
                    <TabsContent value="overview">
                        <OverviewTab view={view} details={details} />
                    </TabsContent>
                    <TabsContent value="deal">
                        <DealTab details={details} />
                    </TabsContent>
                    <TabsContent value="applying">
                        <ApplyingTab view={view} details={details} today={today} />
                    </TabsContent>
                    <TabsContent value="similar">
                        <SimilarCompanies programId={program.id} />
                    </TabsContent>
                </div>
                <aside
                    ref={railRef}
                    aria-label={t("program.sidebar")}
                    className={cn(
                        "divide-line min-w-0 space-y-5 divide-y [&>*:not(:first-child)]:pt-5",
                        railPinned &&
                            "sticky top-[calc(var(--program-bar)+1.5rem)] [@container(max-width:859px)]:static"
                    )}
                >
                    <FitPanel view={view} />
                    <section className="space-y-3">
                        <h2 className="text-ink text-sm font-semibold">
                            {t("tracker.panelTitle")}
                        </h2>
                        <TrackerControls
                            programId={program.id}
                            cycles={program.cycles}
                            canEdit={home.canEdit}
                        />
                    </section>
                </aside>
            </div>
        </Tabs>
    );
}
