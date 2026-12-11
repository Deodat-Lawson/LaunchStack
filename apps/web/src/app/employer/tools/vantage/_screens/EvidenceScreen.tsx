"use client";

import { Plus, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { SkeletonRows } from "~/components/tools/SkeletonRows";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useErrorText } from "~/lib/tools/errorText";
import { useResource } from "~/lib/tools/useResource";
import { usePermissions } from "~/lib/use-permissions";

import { vantageApi, type EvidenceDto } from "../api";
import { EvidenceDialog } from "../_components/EvidenceDialog";
import { EvidenceLog } from "../_components/evidence/EvidenceLog";
import { KindFilter } from "../_components/evidence/KindFilter";
import { EmptyBlock, Notice, Page, PageHeader } from "../_components/look/parts";
import { WeekSuggestions } from "../_components/WeekSuggestions";
import { useOneClick } from "../_lib/actions";
import {
    kindCounts,
    matchesEvidence,
    weekLog,
    type KindFilter as Filter,
} from "../_lib/evidenceLog";
import { todayIso } from "../_lib/format";
import { useHiddenSuggestions } from "../_lib/hidden";
import { weekSuggestions } from "../_lib/suggestions";

/**
 * Evidence as a log: what came in, week by week and day by day, newest
 * first, each piece opening in place. A kind filter and a search box over
 * it; Vantage's nudge on top when nothing has been logged for over a week.
 * Only the creator of a piece can change it.
 */
export function EvidenceScreen() {
    const errorText = useErrorText();
    const t = useTranslations("vantage.evidence");
    const tx = useTranslations("vantage.capture.evidence");
    const tc = useTranslations("common");
    const { can } = usePermissions();
    const canEdit = can("documents.edit");
    const list = useResource("vantage:evidence", () => vantageApi.evidence());
    const overview = useResource("vantage:overview", () => vantageApi.overview());
    const hidden = useHiddenSuggestions();
    const { act, gone } = useOneClick(overview.reload);
    const [filter, setFilter] = useState<Filter>("all");
    const [q, setQ] = useState("");
    const [adding, setAdding] = useState(false);
    const [editing, setEditing] = useState<EvidenceDto | null>(null);
    const [openId, setOpenId] = useState<string | null>(null);

    const items = useMemo(() => list.data?.evidence ?? [], [list.data]);
    const kinds = useMemo(() => kindCounts(items), [items]);
    // A kind that is no longer on file (its last piece removed) falls back to all.
    const active: Filter = filter === "all" || kinds.some(k => k.kind === filter) ? filter : "all";
    const weeks = useMemo(
        () => weekLog(items.filter(e => matchesEvidence(e, active, q))),
        [items, active, q]
    );
    const empty = list.data !== null && items.length === 0;
    const nudges = useMemo(
        () =>
            overview.data && canEdit && !empty
                ? weekSuggestions(overview.data, { today: todayIso(), hidden })
                      .filter(g => g.id === "record")
                      .map(g => ({ ...g, items: g.items.filter(x => x.kind === "log-evidence") }))
                      .filter(g => g.items.length > 0)
                : [],
        [overview.data, hidden, canEdit, empty]
    );

    const remove = async (e: EvidenceDto) => {
        try {
            await vantageApi.deleteEvidence(e.id);
            list.mutate(current => ({ evidence: current.evidence.filter(x => x.id !== e.id) }));
            toast(t("removed"));
        } catch (err) {
            toast.error(errorText(err, t("removeError")));
        }
    };

    const toggleShared = async (e: EvidenceDto) => {
        try {
            const next = e.visibility === "shared" ? "private" : "shared";
            const { evidence } = await vantageApi.patchEvidence(e.id, { visibility: next });
            list.mutate(current => ({
                evidence: current.evidence.map(x => (x.id === e.id ? evidence : x)),
            }));
        } catch (err) {
            toast.error(errorText(err, t("visibilityError")));
        }
    };

    const addButton = (
        <Button variant="outline" onClick={() => setAdding(true)} className="@max-sm:h-10">
            <Plus aria-hidden="true" />
            {t("add")}
        </Button>
    );

    return (
        <Page>
            <PageHeader
                title={tx("title")}
                sub={tx("sub")}
                // From the first render, so a slow or failed read still lets an editor add one;
                // with nothing on file the empty block carries it instead.
                actions={canEdit && !empty ? addButton : undefined}
            />

            {list.error ? (
                <Notice
                    tone="bad"
                    className="mt-6"
                    action={
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void list.reload()}
                            className="@max-sm:h-10"
                        >
                            {tc("actions.tryAgain")}
                        </Button>
                    }
                >
                    {list.error}
                </Notice>
            ) : null}

            {nudges.length > 0 ? (
                <WeekSuggestions
                    groups={nudges}
                    act={act}
                    gone={gone}
                    onLogEvidence={() => setAdding(true)}
                    className="mt-5"
                />
            ) : null}

            {list.loading && !list.data ? (
                <SkeletonRows rows={6} height={58} className="mt-6 rounded-xl" />
            ) : empty ? (
                <EmptyBlock
                    className="mt-6"
                    title={t("emptyTitle")}
                    body={t("emptyBody")}
                    action={canEdit ? addButton : undefined}
                />
            ) : list.data ? (
                <>
                    <div className="@max-sm:flex-col @max-sm:items-stretch mt-5 flex items-center justify-between gap-4">
                        <KindFilter
                            value={active}
                            onChange={next => {
                                setFilter(next);
                                setOpenId(null);
                            }}
                            total={items.length}
                            kinds={kinds}
                        />
                        <div className="@max-sm:w-full relative shrink-0">
                            <Search
                                aria-hidden="true"
                                className="text-ink-3 pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2"
                            />
                            <Input
                                type="search"
                                value={q}
                                onChange={e => setQ(e.target.value)}
                                placeholder={t("searchLabel")}
                                aria-label={t("searchLabel")}
                                // 16rem, not `w-64`: uploadthing's stylesheet redefines
                                // `.w-64` after ours, which would beat `@max-sm:w-full`.
                                className="@max-sm:h-10 @max-sm:w-full h-[34px] w-[16rem] pl-8 text-[13px]"
                            />
                        </div>
                    </div>
                    {weeks.length === 0 ? (
                        <p className="text-ink-2 mt-6 text-[14px] leading-[21px]" role="status">
                            {t("noMatch")}
                        </p>
                    ) : (
                        <EvidenceLog
                            className="mt-5"
                            weeks={weeks}
                            openId={openId}
                            onToggle={id => setOpenId(current => (current === id ? null : id))}
                            canEdit={canEdit}
                            onEdit={setEditing}
                            onToggleShared={e => void toggleShared(e)}
                            onRemove={e => void remove(e)}
                        />
                    )}
                </>
            ) : null}

            {canEdit ? (
                <>
                    <EvidenceDialog
                        open={adding}
                        onOpenChange={setAdding}
                        onSaved={() => {
                            void list.reload();
                            void overview.reload();
                        }}
                    />
                    <EvidenceDialog
                        open={editing !== null}
                        onOpenChange={o => !o && setEditing(null)}
                        initial={editing}
                        onSaved={() => void list.reload()}
                    />
                </>
            ) : null}
        </Page>
    );
}
