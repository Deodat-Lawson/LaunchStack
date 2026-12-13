"use client";

/**
 * /employer/tools/knowledge-graph — the parked entity-graph view (ADR-011).
 *
 * Deliberately linked from no navigation: it shows what stage-F entity
 * extraction produced, which is an index-health question, not a product
 * surface. Chat answers entity questions from the company-facts leg instead.
 */

import { useTranslations } from "next-intl";

import { ToolsStudioShell } from "~/app/employer/_chrome/ToolsStudioShell";
import { GraphView } from "./GraphView";

export default function KnowledgeGraphPage() {
    const t = useTranslations("tools.registry.knowledgeGraph");
    return (
        <ToolsStudioShell>
            {/* The description wraps under the name on a phone. */}
            <header className="border-line bg-panel flex shrink-0 flex-wrap items-baseline gap-x-3 gap-y-1 border-b px-[18px] py-3.5">
                <span className="text-ink whitespace-nowrap text-[13px] font-semibold">
                    {t("name")}
                </span>
                <span className="text-ink-3 text-[11px]">{t("description")}</span>
            </header>
            <div className="relative min-h-0 flex-1">
                <GraphView />
            </div>
        </ToolsStudioShell>
    );
}
