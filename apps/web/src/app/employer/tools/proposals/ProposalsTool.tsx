"use client";

import { BookMarked, Building2, Clock, FileText, Home, Landmark, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "~/components/ui/button";

import { ToolFrame, ToolNotFound, type ToolNavGroup } from "~/components/tool-app/ToolFrame";
import { ToolNavProvider, useToolPathname, type ToolHost } from "~/components/tool-app/nav";

import { ProposalRunSheet } from "./_components/ProposalRunSheet";
import { RunHistory } from "./_components/RunHistory";
import { ProposalsMark } from "./_components/ProposalsMark";
import { ProposalsProvider, runIsLive, useProposals } from "./_lib/context";
import { useCopyText } from "~/lib/tools/copyText";
import { PROPOSALS_ROOTS, proposalsScreenFor, type ProposalsScreen } from "./_lib/screens";
import { ApplicationScreen } from "./_screens/ApplicationScreen";
import { ApplicationsScreen } from "./_screens/ApplicationsScreen";
import { FundersScreen } from "./_screens/FundersScreen";
import { HomeScreen } from "./_screens/HomeScreen";
import { LibraryScreen } from "./_screens/LibraryScreen";
import { ProfileScreen } from "./_screens/ProfileScreen";

/**
 * Proposals: a writing app. Find the funders that fit, turn their call into
 * a checklist, draft every answer from what the workspace's sources prove,
 * review, submit.
 *
 * It is a tab of the workspace, beside the chat and the sources: picking it
 * never leaves `/employer/documents`, so the person's other tabs and split
 * stay as they were. Its screens are app-relative paths inside the tab
 * ("/write/12"); the old `/employer/tools/proposals/...` pages redirect here.
 * The workspace mounts it with `host`; the dev harness mounts it bare.
 */
export function ProposalsTool({ host }: { host?: ToolHost }) {
    return (
        <ToolNavProvider toolId="proposals" roots={PROPOSALS_ROOTS} host={host}>
            <ProposalsProvider basePath="">
                <ProposalsFrame />
            </ProposalsProvider>
        </ToolNavProvider>
    );
}

/** A run in progress, in the bar on every screen: what it is doing, with the current step. */
function RunIndicator() {
    const t = useTranslations("proposals.tool");
    const tKind = useTranslations("proposals.runKind");
    const review = useTranslations("proposals.reviewGate");
    const say = useCopyText();
    const { activeRun, openRunSheet } = useProposals();
    if (!activeRun || !runIsLive(activeRun)) return null;
    const current = activeRun.steps.find(s => s.status === "running");
    const kind = tKind(activeRun.kind);
    // The step's label is the server's words, in the reader's language when it sent a copy.
    const label =
        activeRun.status === "waiting"
            ? review("waiting")
            : current
              ? t("runLabel", { kind, step: say(current.labelCopy, current.label).toLowerCase() })
              : kind;
    return (
        <Button
            type="button"
            variant="ghost"
            onClick={() => openRunSheet()}
            title={label}
            aria-label={t("runAria", { label })}
            className="bg-brand-soft text-brand-ink hover:bg-brand-soft/80 hover:text-brand-ink h-7 max-w-[200px] justify-start gap-2 px-2.5 text-left text-xs font-normal"
        >
            {activeRun.status === "waiting" ? (
                <Clock className="size-3.5" />
            ) : (
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
            )}
            {/* Under 900px of tab width, just the status icon: the bar keeps its rows. */}
            <span className="min-w-0 flex-1 truncate [@container(max-width:899px)]:hidden">
                {label}
            </span>
        </Button>
    );
}

/**
 * One bar for the writing app. Write is the work; Funders is where it
 * starts; Profile and Library are what every draft draws on. The run sheet
 * is the frame's overlay, so any screen's Draft or Find funders opens it
 * over this tab only.
 */
function ProposalsFrame() {
    const t = useTranslations("proposals.tool");
    const tName = useTranslations("tools.registry.proposals");
    const path = useToolPathname();
    const { counts } = useProposals();
    const groups: ToolNavGroup[] = [
        {
            id: "proposals",
            items: [
                { to: "/", label: t("screens.home"), icon: Home, exact: true },
                {
                    to: "/write",
                    label: t("screens.write"),
                    icon: FileText,
                    count: counts?.applications,
                },
                {
                    to: "/funders",
                    label: t("screens.funders"),
                    icon: Landmark,
                    count: counts?.funders,
                },
                { to: "/profile", label: t("screens.profile"), icon: Building2 },
                {
                    to: "/library",
                    label: t("screens.library"),
                    icon: BookMarked,
                    count: counts?.library,
                },
            ],
        },
    ];
    return (
        <ToolFrame
            title={tName("name")}
            mark={<ProposalsMark />}
            groups={groups}
            about={t("about")}
            status={
                <div className="flex items-center gap-1">
                    <RunIndicator />
                    <RunHistory />
                </div>
            }
            overlay={<ProposalRunSheet />}
        >
            <Screen screen={proposalsScreenFor(path)} />
        </ToolFrame>
    );
}

function Screen({ screen }: { screen: ProposalsScreen }) {
    const t = useTranslations("proposals.tool");
    switch (screen.screen) {
        case "home":
            return <HomeScreen />;
        case "applications":
            return <ApplicationsScreen />;
        case "application":
            // Keyed so another proposal starts fresh (its tab, its selected
            // section), as a new page did when each one was a route.
            return <ApplicationScreen key={screen.id} id={screen.id} />;
        case "funders":
            return <FundersScreen />;
        case "profile":
            return <ProfileScreen />;
        case "library":
            return <LibraryScreen />;
        case "not-found":
            return <ToolNotFound home="/" homeLabel={t("homeLabel")} />;
    }
}
