"use client";

import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { SkeletonRows } from "~/components/tools/SkeletonRows";
import { Button } from "~/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { useErrorText } from "~/lib/tools/errorText";
import { useResource } from "~/lib/tools/useResource";
import { usePermissions } from "~/lib/use-permissions";

import { vantageApi, type CommitmentDto } from "../api";
import { CommitmentTimeline } from "../_components/commitments/CommitmentTimeline";
import { DIALOG_FIELD, Field, FormError, SharedChoice } from "../_components/evidence/fields";
import { EmptyBlock, Notice, Page, PageHeader } from "../_components/look/parts";
import { WeekSuggestions } from "../_components/WeekSuggestions";
import { useOneClick } from "../_lib/actions";
import { useBriefWeeks } from "../_lib/briefWeeks";
import { buildTimeline } from "../_lib/commitmentTimeline";
import { addDaysIso, todayIso } from "../_lib/format";
import { useHiddenSuggestions } from "../_lib/hidden";
import { weekSuggestions } from "../_lib/suggestions";

/**
 * Commitments as a timeline: what is open (late ones in the warning colour),
 * what settled and how, with each weekly brief drawn as a dashed line so a
 * promise can be read against the brief that followed it. A promise that is
 * late or due within two days is asked about above the timeline; any open
 * one can be checked in on from its row, and a settled one changed or
 * reopened there.
 */
export function CommitmentsScreen() {
    const t = useTranslations("vantage.capture.commitments");
    const tv = useTranslations("vantage.commitments");
    const tc = useTranslations("common");
    const { can } = usePermissions();
    const canEdit = can("documents.edit");
    const res = useResource("vantage:commitments", () => vantageApi.commitments());
    const overview = useResource("vantage:overview", () => vantageApi.overview());
    const briefWeeks = useBriefWeeks();
    const hidden = useHiddenSuggestions();
    const reloadLedger = res.reload;
    const reloadOverview = overview.reload;
    const refresh = useCallback(
        () => Promise.all([reloadLedger(), reloadOverview()]),
        [reloadLedger, reloadOverview]
    );
    const { act, gone } = useOneClick(refresh);
    const [adding, setAdding] = useState(false);
    const [showEarlier, setShowEarlier] = useState(false);

    const all = useMemo(() => res.data?.commitments ?? [], [res.data]);
    const today = todayIso();
    const timeline = useMemo(
        () => buildTimeline({ commitments: all, briefWeeks, today, showEarlier }),
        [all, briefWeeks, today, showEarlier]
    );
    // Only "did it happen?" for promises this viewer may answer; the agenda's
    // other nudges belong to the weekly brief, not here.
    const followThrough = useMemo(() => {
        if (!overview.data || !canEdit) return [];
        const editable = new Set(all.filter(item => item.canEdit).map(item => item.id));
        return weekSuggestions(overview.data, { today, hidden })
            .filter(group => group.id === "follow-through")
            .map(group => ({
                ...group,
                items: group.items.filter(
                    item => item.kind === "check-in" && editable.has(item.commitment.id)
                ),
            }))
            .filter(group => group.items.length > 0);
    }, [overview.data, today, hidden, canEdit, all]);
    const empty = res.data !== null && all.length === 0;
    const addButton = (
        <Button variant="outline" onClick={() => setAdding(true)} className="@max-sm:h-10">
            <Plus aria-hidden="true" />
            {tv("add")}
        </Button>
    );

    return (
        <Page>
            <PageHeader
                title={t("title")}
                sub={
                    res.data && !empty
                        ? // The legend sentence is for the timeline, which a phone does not draw.
                          t.rich("subLine", {
                              counts: t("sub", timeline.counts),
                              legend: t("legendSentence"),
                              wide: chunks => <span className="@max-sm:hidden">{chunks}</span>,
                          })
                        : undefined
                }
                // From the first render, so a slow or failed read still lets an editor add one;
                // with nothing on file the empty block carries it instead.
                actions={canEdit && !empty ? addButton : undefined}
            />

            {res.error ? (
                <Notice
                    tone="bad"
                    className="mt-6"
                    action={
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void res.reload()}
                            className="@max-sm:h-10"
                        >
                            {tc("actions.tryAgain")}
                        </Button>
                    }
                >
                    {res.error}
                </Notice>
            ) : null}

            {followThrough.length > 0 ? (
                <WeekSuggestions groups={followThrough} act={act} gone={gone} className="mt-6" />
            ) : null}

            {res.loading && !res.data ? (
                <SkeletonRows rows={4} height={60} className="mt-6 rounded-xl" />
            ) : empty ? (
                <EmptyBlock
                    className="mt-6"
                    title={tv("emptyTitle")}
                    body={tv("emptyBody")}
                    action={canEdit ? addButton : undefined}
                />
            ) : res.data ? (
                <CommitmentTimeline
                    className="mt-6"
                    timeline={timeline}
                    canEdit={canEdit}
                    showEarlier={showEarlier}
                    onShowEarlier={setShowEarlier}
                    onChanged={() => void refresh()}
                />
            ) : null}

            {canEdit ? (
                <AddCommitmentDialog
                    open={adding}
                    onOpenChange={setAdding}
                    onSaved={() => void refresh()}
                />
            ) : null}
        </Page>
    );
}

function AddCommitmentDialog({
    open,
    onOpenChange,
    onSaved,
}: {
    open: boolean;
    onOpenChange: (o: boolean) => void;
    onSaved: (c: CommitmentDto) => void;
}) {
    const errorText = useErrorText();
    const t = useTranslations("vantage.commitments");
    const tt = useTranslations("vantage.topicDialog");
    const td = useTranslations("vantage.decisionDialog");
    const tc = useTranslations("common");
    const [title, setTitle] = useState("");
    const [owner, setOwner] = useState("");
    const [dueOn, setDueOn] = useState(addDaysIso(todayIso(), 7));
    const [test, setTest] = useState("");
    const [shared, setShared] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        if (!open) return;
        setTitle("");
        setOwner("");
        setDueOn(addDaysIso(todayIso(), 7));
        setTest("");
        setShared(false);
        setError(null);
    }, [open]);
    const save = async () => {
        setBusy(true);
        setError(null);
        try {
            const { commitment } = await vantageApi.addCommitment({
                title,
                owner,
                dueOn,
                test: test || null,
                shared,
            });
            toast(t("added"));
            onSaved(commitment);
            onOpenChange(false);
        } catch (e) {
            setError(errorText(e, tt("saveError")));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[520px]">
                <DialogHeader>
                    <DialogTitle className="text-[16px] leading-[22px]">{t("add")}</DialogTitle>
                    <DialogDescription className="text-ink-2 text-[13px] leading-[19px]">
                        {t("addDescription")}
                    </DialogDescription>
                </DialogHeader>
                <div className="grid gap-3.5">
                    <Field label={td("action")} htmlFor="c-title">
                        <Input
                            id="c-title"
                            value={title}
                            onChange={e => setTitle(e.target.value)}
                            autoFocus
                            placeholder={t("actionPlaceholder")}
                            className={DIALOG_FIELD}
                        />
                    </Field>
                    <div className="grid gap-3.5 sm:grid-cols-2">
                        <Field label={tt("owner")} htmlFor="c-owner">
                            <Input
                                id="c-owner"
                                value={owner}
                                onChange={e => setOwner(e.target.value)}
                                placeholder={tt("ownerPlaceholder")}
                                className={DIALOG_FIELD}
                            />
                        </Field>
                        <Field label={tt("due")} htmlFor="c-due">
                            <Input
                                id="c-due"
                                type="date"
                                value={dueOn}
                                onChange={e => setDueOn(e.target.value)}
                                className={DIALOG_FIELD}
                            />
                        </Field>
                    </div>
                    <Field label={td("test")} htmlFor="c-test" hint={t("testHint")}>
                        <Input
                            id="c-test"
                            value={test}
                            onChange={e => setTest(e.target.value)}
                            placeholder={td("testPlaceholder")}
                            className={DIALOG_FIELD}
                        />
                    </Field>
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                        <div
                            id="commitment-visible"
                            className="text-ink-2 text-[13px] leading-[19px]"
                        >
                            {td("visible")}
                        </div>
                        <SharedChoice
                            shared={shared}
                            onChange={setShared}
                            labelledBy="commitment-visible"
                            disabled={busy}
                        />
                    </div>
                    <FormError message={error} />
                </div>
                <DialogFooter>
                    <Button
                        variant="outline"
                        onClick={() => onOpenChange(false)}
                        disabled={busy}
                        className={DIALOG_FIELD}
                    >
                        {tc("actions.cancel")}
                    </Button>
                    <Button
                        onClick={() => void save()}
                        disabled={busy || !title.trim() || !owner.trim() || !dueOn || !test.trim()}
                        className={DIALOG_FIELD}
                    >
                        {tc("actions.add")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
