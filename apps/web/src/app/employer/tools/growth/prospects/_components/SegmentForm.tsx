"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import {
    SEGMENT_LIMITS,
    fitSegmentName,
    segmentLimitProblems,
    type SegmentLimitProblem,
} from "~/lib/prospects/segment-limits";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { useResource } from "~/lib/tools/useResource";
import { cn } from "~/lib/utils";

import { prospectsApi, type NewSegmentInput } from "../api";

/** Either comma: people typing Chinese reach for the full-width one. */
const LIST_SPLIT = /[,，、]/;

type Intent = NonNullable<NewSegmentInput["intent"]>;

/** A segment's name from the first words of a description: "Tech companies worth $3B…". */
function shortName(text: string): string {
    const words = text.trim().split(/\s+/);
    return words.length > 6 ? `${words.slice(0, 6).join(" ")}…` : text.trim();
}

/** "What you sell" shows how much it holds from this share of its limit on. */
const COUNT_FROM = 0.8;

/** A sentence the server refused one answer with, shown under that answer. */
export interface SegmentFieldError {
    field: SegmentLimitProblem["field"];
    message: string;
}

/**
 * The answer a failed create names (`{ field }` in the error's body, as the
 * segment routes send for a place they cannot find or an answer over its
 * limit), with the sentence to show under it; null for any other failure.
 */
export function segmentFieldError(error: unknown, message: string): SegmentFieldError | null {
    const body =
        error && typeof error === "object" ? (error as { body?: unknown }).body : undefined;
    const field =
        body && typeof body === "object" ? (body as { field?: unknown }).field : undefined;
    return field === "places" || field === "buyers" || field === "offering"
        ? { field, message }
        : null;
}

/**
 * Two kinds of list. "Find buyers" (the default): who you sell to, in three answers: what you sell, who buys it, and where.
 * The first and last are drafted from the company profile (its description
 * and headquarters); "who buys" is always the member's, because the seller's
 * own industry says nothing about its customers'. Places are typed the way
 * people write them ("Baltimore, MD, USA; Netherlands", or "Worldwide"), not
 * as ISO codes. `fieldError` is the server's refusal of one answer; it shows
 * under that answer until the answer is changed.
 * "Find companies like this": a description of the companies themselves
 * ("tech companies worth $3B or more") and where — each found company is
 * checked against the description, not against what you sell.
 */
export function SegmentForm({
    idPrefix,
    submitLabel,
    busy,
    onSubmit,
    autoFocus = false,
    fieldError = null,
}: {
    idPrefix: string;
    submitLabel: string;
    busy: boolean;
    onSubmit: (input: NewSegmentInput) => void;
    autoFocus?: boolean;
    fieldError?: SegmentFieldError | null;
}) {
    const t = useTranslations("growth.prospects.setup");
    const suggestion = useResource("segment-suggestion", () => prospectsApi.segmentSuggestion());
    const [intent, setIntent] = useState<Intent>("partners");
    const [description, setDescription] = useState("");
    const [offering, setOffering] = useState("");
    const [buyers, setBuyers] = useState("");
    const [where, setWhere] = useState("");
    const [touched, setTouched] = useState({ offering: false, where: false });
    // The refusal last answered by editing its field: it stays hidden after.
    const [answered, setAnswered] = useState<SegmentFieldError | null>(null);
    const serverProblem = (field: SegmentFieldError["field"]) =>
        fieldError && fieldError !== answered && fieldError.field === field
            ? fieldError.message
            : null;
    const answer = (field: SegmentFieldError["field"]) => {
        if (fieldError?.field === field) setAnswered(fieldError);
    };

    // Fill in the draft once it arrives, without overwriting what the member typed.
    const draft = suggestion.data?.suggestion;
    useEffect(() => {
        if (!draft) return;
        if (!touched.offering && draft.offering) setOffering(draft.offering);
        if (!touched.where && draft.place) setWhere(draft.place);
        // Only when the draft arrives.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [draft]);

    const industries = buyers
        .split(LIST_SPLIT)
        .map(s => s.trim())
        .filter(Boolean);
    const places = where
        .split(/[;\n]+/)
        .map(s => s.trim())
        .filter(Boolean);
    const companies = intent === "companies";
    // Over a limit says so beside the answer, before anything is sent. A
    // "companies" list keeps its description as the offering, so the
    // offering's limit is the description's.
    const problems = companies
        ? segmentLimitProblems({ offering: description.trim(), industries: [], places })
        : segmentLimitProblems({ offering: offering.trim(), industries, places });
    const problemFor = (field: SegmentLimitProblem["field"]) =>
        problems.find(p => p.field === field);
    // Over a limit first (it is what is in the box now), else the server's refusal.
    const problemText = (field: SegmentLimitProblem["field"]) => {
        const problem = problemFor(field);
        return problem
            ? t(problem.key, { count: problem.count, max: problem.max })
            : serverProblem(field);
    };
    const buyersProblem = problemText("buyers");
    const placesProblem = problemText("places");
    const offeringProblem = problemText("offering");
    const offeringLength = offering.trim().length;
    const showCount = offeringLength >= SEGMENT_LIMITS.offering * COUNT_FROM;

    const valid =
        problems.length === 0 &&
        places.length > 0 &&
        (companies
            ? description.trim().length > 0
            : offering.trim().length > 0 && industries.length > 0);

    const submit = () => {
        if (!valid || busy) return;
        if (companies) {
            onSubmit({
                intent: "companies",
                name: fitSegmentName(
                    t("defaultName", { buyers: shortName(description), where: places[0]! })
                ),
                offering: description.trim(),
                industries: [],
                places,
            });
            return;
        }
        onSubmit({
            // Made from the answers, so cut to fit rather than refused.
            name: fitSegmentName(
                t("defaultName", {
                    buyers: industries.slice(0, 2).join(", "),
                    where: places[0]!,
                })
            ),
            offering: offering.trim(),
            industries,
            places,
        });
    };

    return (
        <form
            className="grid gap-4"
            onSubmit={e => {
                e.preventDefault();
                submit();
            }}
        >
            <ToggleGroup
                type="single"
                value={intent}
                onValueChange={v => v && setIntent(v as Intent)}
                size="sm"
                className="border-line bg-panel w-full rounded-md border p-0.5"
                aria-label={t("intent.aria")}
            >
                <ToggleGroupItem
                    value="partners"
                    className="data-[state=on]:shadow-1 h-8 flex-1 rounded-[5px] px-3 text-[13px]"
                >
                    {t("intent.partners")}
                </ToggleGroupItem>
                <ToggleGroupItem
                    value="companies"
                    className="data-[state=on]:shadow-1 h-8 flex-1 rounded-[5px] px-3 text-[13px]"
                >
                    {t("intent.companies")}
                </ToggleGroupItem>
            </ToggleGroup>
            {companies && (
                <div className="grid gap-1.5">
                    <Label htmlFor={`${idPrefix}-describe`} className="text-[13px] font-medium">
                        {t("describe")}
                    </Label>
                    <Textarea
                        id={`${idPrefix}-describe`}
                        rows={2}
                        value={description}
                        onChange={e => setDescription(e.target.value)}
                        placeholder={t("describePlaceholder")}
                        autoFocus={autoFocus}
                        aria-describedby={`${idPrefix}-describe-hint`}
                    />
                    <p
                        id={`${idPrefix}-describe-hint`}
                        className={cn("text-xs", offeringProblem ? "text-danger" : "text-ink-3")}
                        role={offeringProblem ? "alert" : undefined}
                    >
                        {offeringProblem ?? t("describeHint")}
                    </p>
                </div>
            )}
            <div className={companies ? "hidden" : "grid gap-1.5"}>
                <Label htmlFor={`${idPrefix}-buyers`} className="text-[13px] font-medium">
                    {t("buyers")}
                </Label>
                <Input
                    id={`${idPrefix}-buyers`}
                    value={buyers}
                    onChange={e => {
                        setBuyers(e.target.value);
                        answer("buyers");
                    }}
                    placeholder={t("buyersPlaceholder")}
                    autoFocus={autoFocus}
                    aria-invalid={buyersProblem ? true : undefined}
                    aria-describedby={`${idPrefix}-buyers-hint`}
                />
                <p
                    id={`${idPrefix}-buyers-hint`}
                    className={cn("text-xs", buyersProblem ? "text-danger" : "text-ink-3")}
                    role={buyersProblem ? "alert" : undefined}
                >
                    {buyersProblem ?? t("buyersHint")}
                </p>
            </div>
            <div className="grid gap-1.5">
                <Label htmlFor={`${idPrefix}-where`} className="text-[13px] font-medium">
                    {t("where")}
                </Label>
                <Input
                    id={`${idPrefix}-where`}
                    value={where}
                    onChange={e => {
                        setWhere(e.target.value);
                        setTouched(v => ({ ...v, where: true }));
                        answer("places");
                    }}
                    placeholder={t("wherePlaceholder")}
                    aria-invalid={placesProblem ? true : undefined}
                    aria-describedby={`${idPrefix}-where-hint`}
                />
                <p
                    id={`${idPrefix}-where-hint`}
                    className={cn("text-xs", placesProblem ? "text-danger" : "text-ink-3")}
                    role={placesProblem ? "alert" : undefined}
                >
                    {placesProblem ??
                        (companies
                            ? t("whereHintCompanies")
                            : draft?.basis.headquarters && !touched.where
                              ? t("whereFromProfile")
                              : t("whereHint"))}
                </p>
            </div>
            <div className={companies ? "hidden" : "grid gap-1.5"}>
                <Label htmlFor={`${idPrefix}-offering`} className="text-[13px] font-medium">
                    {t("offering")}
                </Label>
                <Textarea
                    id={`${idPrefix}-offering`}
                    rows={2}
                    value={offering}
                    onChange={e => {
                        setOffering(e.target.value);
                        setTouched(v => ({ ...v, offering: true }));
                        answer("offering");
                    }}
                    placeholder={t("offeringPlaceholder")}
                    aria-invalid={offeringProblem ? true : undefined}
                    aria-describedby={`${idPrefix}-offering-hint`}
                />
                <div className="flex items-start justify-between gap-3">
                    <p
                        id={`${idPrefix}-offering-hint`}
                        className={cn("text-xs", offeringProblem ? "text-danger" : "text-ink-3")}
                        role={offeringProblem ? "alert" : undefined}
                    >
                        {offeringProblem ??
                            (draft?.basis.profile && !touched.offering
                                ? t("offeringFromProfile")
                                : t("offeringHint"))}
                    </p>
                    {showCount && (
                        <span
                            data-testid={`${idPrefix}-offering-count`}
                            className={cn(
                                "shrink-0 text-xs tabular-nums",
                                problemFor("offering") ? "text-danger" : "text-ink-3"
                            )}
                        >
                            {t("offeringCount", {
                                count: offeringLength,
                                max: SEGMENT_LIMITS.offering,
                            })}
                        </span>
                    )}
                </div>
            </div>
            <div className="flex items-center justify-end gap-2">
                <Button type="submit" size="sm" disabled={!valid || busy}>
                    {busy && <Spinner className="size-3.5" />}
                    {submitLabel}
                </Button>
            </div>
        </form>
    );
}
