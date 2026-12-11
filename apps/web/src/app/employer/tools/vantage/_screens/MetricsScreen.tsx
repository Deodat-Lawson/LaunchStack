"use client";

import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import { ConfirmDialog } from "~/components/ui/confirm-dialog";
import { Skeleton } from "~/components/ui/skeleton";
import { useErrorText } from "~/lib/tools/errorText";
import { useResource } from "~/lib/tools/useResource";
import { usePermissions } from "~/lib/use-permissions";

import { vantageApi, type MetricDefinitionDto, type MetricObservationDto } from "../api";
import { EmptyBlock, Notice, Page, PageHeader } from "../_components/look/parts";
import { metricQuestions } from "../_components/MetricSuggestions";
import { BriefsCard } from "../_components/metrics/BriefsCard";
import { MetricCard } from "../_components/metrics/MetricCard";
import {
    DefineMetricDialog,
    ImportDialog,
    RecordDialog,
} from "../_components/metrics/MetricDialogs";
import { RecordedNumbers } from "../_components/metrics/RecordedNumbers";
import { useOneClick } from "../_lib/actions";
import { useBriefRuns } from "../_lib/briefWeeks";
import { useVantageFormat } from "../_lib/format";
import { useHiddenSuggestions } from "../_lib/hidden";
import { MAX_WEEKS, briefMarks, weekAxis, weeklyNumbers } from "../_lib/metricsChart";

/**
 * Metrics as lines by week, with each weekly brief marked as a dashed line,
 * so what followed a decision is there to see. Each card says the latest
 * number and its change, what the metric counts, and what Vantage asks
 * about it: two sources to settle, or no number yet this week. The numbers
 * on file are one click away, in a table under the cards. Every metric write
 * needs `documents.edit` on the server, so a viewer without it reads the same
 * cards and table with no way to write.
 */
export function MetricsScreen() {
    const errorText = useErrorText();
    const t = useTranslations("vantage.capture.metrics");
    const tm = useTranslations("vantage.metrics");
    const tc = useTranslations("common");
    const fmt = useVantageFormat();
    const { can } = usePermissions();
    const canEdit = can("documents.edit");
    const metrics = useResource("vantage:metrics", () => vantageApi.metrics());
    const overview = useResource("vantage:overview", () => vantageApi.overview());
    const briefRuns = useBriefRuns();
    const hidden = useHiddenSuggestions();
    const reloadMetrics = metrics.reload;
    const reloadOverview = overview.reload;
    const refresh = useCallback(
        () => Promise.all([reloadMetrics(), reloadOverview()]),
        [reloadMetrics, reloadOverview]
    );
    const { act, gone } = useOneClick(refresh);
    const [defining, setDefining] = useState<MetricDefinitionDto | null | "new">(null);
    const [recording, setRecording] = useState<string | null>(null);
    const [importing, setImporting] = useState(false);
    /** The metric a Remove has been asked for, pending the confirm dialog. */
    const [removing, setRemoving] = useState<MetricDefinitionDto | null>(null);
    const [tableOpen, setTableOpen] = useState(false);
    const tableId = useId();

    const definitions = useMemo(() => metrics.data?.definitions ?? [], [metrics.data]);
    const observations = useMemo(() => metrics.data?.observations ?? [], [metrics.data]);
    const weeks = useMemo(() => weekAxis(observations, MAX_WEEKS), [observations]);
    const weekLabels = useMemo(() => weeks.map(w => fmt.date(w)), [weeks, fmt]);
    const marks = useMemo(
        () =>
            briefMarks(
                weeks,
                briefRuns.map(run => run.week)
            ).map(mark => ({ position: mark.position, label: t("briefMark") })),
        [weeks, briefRuns, t]
    );
    /** The briefs behind the lines, and any written since the latest week on the axis. */
    const listedBriefs = useMemo(
        () =>
            weeks.length > 0 ? briefRuns.filter(run => run.week >= weeks[0]!) : briefRuns.slice(-3),
        [weeks, briefRuns]
    );
    const signals = overview.data?.signals ?? null;
    const agendaWeek = overview.data?.agendaWeek ?? null;
    const questions = useMemo(
        () => metricQuestions(signals, agendaWeek, gone, hidden),
        [signals, agendaWeek, gone, hidden]
    );

    // The table opened from the briefs card comes into view.
    useEffect(() => {
        if (!tableOpen) return;
        const table = document.getElementById(tableId);
        table?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    }, [tableOpen, tableId]);

    const removeDefinition = async (d: MetricDefinitionDto) => {
        try {
            await vantageApi.deleteMetric(d.id);
            toast(tm("removed"));
            void refresh();
        } catch (e) {
            toast.error(errorText(e, tm("removeError")));
        }
    };

    const removeObservation = async (o: MetricObservationDto) => {
        try {
            await vantageApi.deleteObservation(o.id);
            metrics.mutate(c => ({
                ...c,
                observations: c.observations.filter(x => x.id !== o.id),
            }));
            void reloadOverview();
        } catch (e) {
            toast.error(errorText(e, tm("removeError")));
        }
    };

    const loaded = metrics.data !== null;
    const empty = loaded && definitions.length === 0;
    const importButton = (
        <Button variant="ghost" onClick={() => setImporting(true)} className="@max-sm:h-10">
            {t("importCsv")}
        </Button>
    );

    return (
        <Page>
            <PageHeader
                title={t("title")}
                sub={
                    loaded
                        ? definitions.length > 0
                            ? t("sub", { count: definitions.length })
                            : t("subEmpty")
                        : undefined
                }
                // From the first render, so a slow or failed read still lets an editor import
                // or define; with nothing defined the empty block carries them instead.
                actions={
                    canEdit && !empty ? (
                        <>
                            {importButton}
                            <Button
                                variant="ghost"
                                onClick={() => setDefining("new")}
                                className="@max-sm:h-10"
                            >
                                {t("defineMetric")}
                            </Button>
                            <Button
                                variant="outline"
                                onClick={() => setRecording(definitions[0]?.id ?? null)}
                                disabled={definitions.length === 0}
                                className="@max-sm:h-10"
                            >
                                <Plus aria-hidden="true" />
                                {tm("recordNumber")}
                            </Button>
                        </>
                    ) : undefined
                }
            />

            {metrics.error ? (
                <Notice
                    tone="bad"
                    className="mt-6"
                    action={
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void metrics.reload()}
                            className="@max-sm:h-10"
                        >
                            {tc("actions.tryAgain")}
                        </Button>
                    }
                >
                    {metrics.error}
                </Notice>
            ) : null}

            {metrics.loading && !loaded ? (
                <div className="@max-lg:grid-cols-1 mt-6 grid grid-cols-2 gap-4" aria-busy="true">
                    {[0, 1, 2, 3].map(i => (
                        <div
                            key={i}
                            className="border-line bg-panel flex flex-col gap-3 rounded-xl border px-5 py-[18px]"
                        >
                            <Skeleton className="h-4 w-1/3" />
                            <Skeleton className="h-3 w-2/3" />
                            <Skeleton className="h-[150px] w-full" />
                        </div>
                    ))}
                </div>
            ) : empty ? (
                <EmptyBlock
                    className="mt-6"
                    title={t("empty.title")}
                    body={t("empty.body")}
                    action={
                        canEdit ? (
                            <>
                                <Button
                                    variant="outline"
                                    onClick={() => setDefining("new")}
                                    className="@max-sm:h-10"
                                >
                                    <Plus aria-hidden="true" />
                                    {t("defineMetric")}
                                </Button>
                                {importButton}
                            </>
                        ) : undefined
                    }
                />
            ) : loaded ? (
                <>
                    <div className="@max-lg:grid-cols-1 mt-6 grid grid-cols-2 gap-4">
                        {definitions.map(definition => (
                            <MetricCard
                                key={definition.id}
                                definition={definition}
                                numbers={weeklyNumbers(definition.id, observations)}
                                weeks={weeks}
                                weekLabels={weekLabels}
                                marks={marks}
                                maxWeeks={MAX_WEEKS}
                                conflicts={questions.conflicts.get(definition.id) ?? []}
                                missing={questions.missing.has(definition.id)}
                                week={agendaWeek}
                                observations={observations}
                                canEdit={canEdit}
                                act={act}
                                onRecord={setRecording}
                                onEdit={() => setDefining(definition)}
                                onRemove={() => setRemoving(definition)}
                            />
                        ))}
                        <BriefsCard
                            briefs={listedBriefs}
                            numbers={observations.length}
                            tableId={tableId}
                            tableOpen={tableOpen}
                            onToggleTable={() => setTableOpen(open => !open)}
                        />
                    </div>
                    {tableOpen && observations.length > 0 ? (
                        <RecordedNumbers
                            id={tableId}
                            observations={observations}
                            definitions={definitions}
                            onRemove={canEdit ? o => void removeObservation(o) : undefined}
                        />
                    ) : null}
                </>
            ) : null}

            {canEdit ? (
                <>
                    <DefineMetricDialog
                        open={defining !== null}
                        onOpenChange={o => !o && setDefining(null)}
                        initial={defining === "new" ? null : defining}
                        onSaved={() => void refresh()}
                    />
                    <RecordDialog
                        open={recording !== null}
                        onOpenChange={o => !o && setRecording(null)}
                        definitions={definitions}
                        initialMetricId={recording}
                        onSaved={() => void refresh()}
                    />
                    <ImportDialog
                        open={importing}
                        onOpenChange={setImporting}
                        onDone={() => void refresh()}
                    />
                    <ConfirmDialog
                        open={removing !== null}
                        onOpenChange={next => {
                            if (!next) setRemoving(null);
                        }}
                        title={tm("removeTitle", { name: removing?.name ?? "" })}
                        description={tm("removeBody")}
                        confirmLabel={tm("removeMetric")}
                        onConfirm={() => {
                            const target = removing;
                            setRemoving(null);
                            if (target) void removeDefinition(target);
                        }}
                    />
                </>
            ) : null}
        </Page>
    );
}
