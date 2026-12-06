// POST /api/prospects/segments/batch — SegmentBatchInput → 201 { segments: SegmentDto[] }
// Several segments at once from a reviewed draft: each its own name and
// kinds of buyer; what you sell, "Not a fit" and the checked places shared.
// The places come from /api/prospects/places/check and are not looked up
// again. All are created, or none.
import type { NextRequest } from "next/server";
import { z } from "zod";

import { requestTranslator } from "~/i18n/server";
import { SEGMENT_LIMITS } from "~/lib/prospects/segment-limits";
import { createSegments } from "~/server/prospects/service";

import {
    error,
    handleProspectsError,
    json,
    prospectsContext,
    prospectsT,
    readBody,
} from "../../_http";

export const runtime = "nodejs";

const BATCH_LIMITS = {
    segments: 12,
    name: SEGMENT_LIMITS.name,
    kinds: SEGMENT_LIMITS.buyers,
    /** Characters in one kind: the pipeline's categories cap. */
    kind: 128,
    offering: SEGMENT_LIMITS.offering,
    notFit: 4_000,
    territories: SEGMENT_LIMITS.places,
    /** Characters in a territory's region, as the geocoder named it. */
    region: SEGMENT_LIMITS.place,
} as const;

/** The shape only; what each answer may hold is checked after, naming the answer. */
const BatchSchema = z.object({
    offering: z.string().nullish(),
    notFit: z.string().nullish(),
    territories: z.array(z.object({ country: z.string(), region: z.string().nullish() })).nullish(),
    segments: z.array(
        z.object({ name: z.string().nullish(), kinds: z.array(z.string()).nullish() })
    ),
});

export async function POST(request: NextRequest) {
    const auth = await prospectsContext();
    if (!auth.ok) return auth.response;
    try {
        const t = prospectsT(request);
        const parsed = BatchSchema.safeParse(await readBody(request));
        if (!parsed.success)
            return error(requestTranslator(request, "errors.api")("validationFailed"), 400);
        const body = parsed.data;

        if (body.segments.length === 0 || body.segments.length > BATCH_LIMITS.segments)
            return error(
                t("batchSegmentsCount", {
                    count: body.segments.length,
                    max: BATCH_LIMITS.segments,
                }),
                400,
                { field: "segments" }
            );
        const segments: Array<{ name: string; kinds: string[] }> = [];
        for (const [index, segment] of body.segments.entries()) {
            const name = segment.name?.trim() ?? "";
            if (!name) return error(t("segmentNameRequired"), 400, { field: "name", index });
            if (name.length > BATCH_LIMITS.name)
                return error(
                    t("segmentNameTooLong", { count: name.length, max: BATCH_LIMITS.name }),
                    400,
                    { field: "name", index }
                );
            // Each kind once, as first written.
            const seen = new Set<string>();
            const kinds = (segment.kinds ?? [])
                .map(kind => kind.trim())
                .filter(
                    kind => kind && !seen.has(kind.toLowerCase()) && seen.add(kind.toLowerCase())
                );
            if (kinds.length === 0)
                return error(t("segmentKindsRequired"), 400, { field: "kinds", index });
            if (kinds.length > BATCH_LIMITS.kinds)
                return error(
                    t("buyersTooMany", { count: kinds.length, max: BATCH_LIMITS.kinds }),
                    400,
                    { field: "kinds", index }
                );
            const longest = Math.max(...kinds.map(kind => kind.length));
            if (longest > BATCH_LIMITS.kind)
                return error(t("buyerTooLong", { count: longest, max: BATCH_LIMITS.kind }), 400, {
                    field: "kinds",
                    index,
                });
            segments.push({ name, kinds });
        }

        const offering = body.offering?.trim() ?? "";
        if (!offering) return error(t("offeringRequired"), 400, { field: "offering" });
        if (offering.length > BATCH_LIMITS.offering)
            return error(
                t("offeringTooLong", { count: offering.length, max: BATCH_LIMITS.offering }),
                400,
                { field: "offering" }
            );
        const notFit = body.notFit?.trim() ?? "";
        if (notFit.length > BATCH_LIMITS.notFit)
            return error(
                t("notFitTooLong", { count: notFit.length, max: BATCH_LIMITS.notFit }),
                400,
                { field: "notFit" }
            );

        const territories = body.territories ?? [];
        if (territories.length === 0) return error(t("sayWhere"), 400, { field: "places" });
        if (territories.length > BATCH_LIMITS.territories)
            return error(
                t("placesTooMany", {
                    count: territories.length,
                    max: BATCH_LIMITS.territories,
                }),
                400,
                { field: "places" }
            );
        if (territories.some(territory => !/^[A-Za-z]{2}$/.test(territory.country.trim())))
            return error(t("countryCodes"), 400, { field: "places" });
        const region = Math.max(
            ...territories.map(territory => territory.region?.trim().length ?? 0)
        );
        if (region > BATCH_LIMITS.region)
            return error(t("placeTooLong", { count: region, max: BATCH_LIMITS.region }), 400, {
                field: "places",
            });

        const created = await createSegments(auth.ctx, {
            offering,
            notFit: notFit || undefined,
            territories: territories.map(territory => {
                const name = territory.region?.trim();
                const country = territory.country.trim().toUpperCase();
                return name ? { country, region: name } : { country };
            }),
            segments,
        });
        return json({ segments: created }, 201);
    } catch (err) {
        return handleProspectsError("POST segments/batch", err, request);
    }
}
