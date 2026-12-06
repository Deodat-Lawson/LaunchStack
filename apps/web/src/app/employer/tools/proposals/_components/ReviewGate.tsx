"use client";
import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { proposalsApi, type AssessmentRequest, type ReviewDecision } from "../api";
import { useProposals } from "../_lib/context";

export function ReviewGate({ runId, request }: { runId: string; request: AssessmentRequest }) {
    const t = useTranslations("proposals.reviewGate");
    const formatter = useFormatter();
    const { trackRun } = useProposals();
    const [feedback, setFeedback] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    async function decide(decision: ReviewDecision) {
        setPending(true);
        setError("");
        try {
            const { run } = await proposalsApi.decide(
                runId,
                request.id,
                request.revision,
                decision,
                feedback
            );
            trackRun(run);
        } catch (e) {
            setError(e instanceof Error ? e.message : t("failed"));
        } finally {
            setPending(false);
        }
    }
    return (
        <section className="border-line grid gap-3 border-b py-4 text-sm">
            <h3 className="text-ink font-semibold">
                {t("revision", { revision: request.revision })}
            </h3>
            <p>
                {t(request.assessment.eligible ? "eligible" : "ineligible")} ·{" "}
                {request.assessment.summary}
            </p>
            <ul className="grid gap-2">
                {request.assessment.findings.map((f, i) => (
                    <li key={i}>
                        <strong>{f.condition}</strong> · {f.reason}{" "}
                        {f.cites.map(n => `[${n}]`).join(" ")}
                    </li>
                ))}
            </ul>
            {request.assessment.citations.map(c => (
                <p key={c.n} className="text-ink-2 text-xs">
                    {c.documentId ? (
                        <a
                            className="text-brand-ink underline"
                            href={
                                c.versionId
                                    ? `/api/documents/${c.documentId}/versions/${c.versionId}/content`
                                    : `/employer/documents?source=d${c.documentId}`
                            }
                            target="_blank"
                            rel="noreferrer"
                        >
                            [{c.n}] {c.title}
                        </a>
                    ) : (
                        <span>
                            [{c.n}] {c.title}
                        </span>
                    )}{" "}
                    · {c.quote}
                </p>
            ))}
            {!request.decision && (
                <p className="text-ink-3">
                    {t("deadline", {
                        date: formatter.dateTime(new Date(request.deadline), {
                            dateStyle: "medium",
                            timeStyle: "short",
                        }),
                    })}
                </p>
            )}
            {request.canDecide && (
                <>
                    <Label htmlFor="grants-review-feedback">{t("feedback")}</Label>
                    <Textarea
                        id="grants-review-feedback"
                        value={feedback}
                        maxLength={4000}
                        onChange={e => setFeedback(e.target.value)}
                    />
                    <div className="flex flex-wrap gap-2">
                        {request.choices.map(d => (
                            <Button
                                key={d}
                                size="sm"
                                variant={d === "approve" ? "default" : "outline"}
                                disabled={pending || (d === "revise" && !feedback.trim())}
                                onClick={() => void decide(d)}
                            >
                                {t(d)}
                            </Button>
                        ))}
                    </div>
                </>
            )}
            {error && (
                <p role="alert" className="text-danger">
                    {error}
                </p>
            )}
        </section>
    );
}
