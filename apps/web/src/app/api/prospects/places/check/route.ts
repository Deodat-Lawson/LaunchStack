// POST /api/prospects/places/check — { places: string[] } → { places: CheckedPlace[] }
// Each place looked up once, before any segment is made from it: "ok" when
// found and recognisably the same place, "weak" when the find shares no word
// with what was typed ("fda" → Tchien, Liberia), "notFound" when nothing
// matched. The checked territories go to /segments/batch, which never looks
// them up again.
import type { NextRequest } from "next/server";

import { checkPlaces } from "~/server/prospects/service";

import {
    error,
    handleProspectsError,
    json,
    prospectsContext,
    prospectsT,
    readBody,
} from "../../_http";
import { refuseOverLimit } from "../../_limit";

export const runtime = "nodejs";
/** Up to 20 lookups, a little over a second apart (OpenStreetMap's usage policy). */
export const maxDuration = 60;

const PLACE_CHECK_LIMITS = {
    places: 20,
    /** Characters in one place. */
    place: 128,
} as const;

export async function POST(request: NextRequest) {
    const auth = await prospectsContext();
    if (!auth.ok) return auth.response;
    const limited = await refuseOverLimit(request, auth.ctx.userId, {
        name: "places-check",
        maxRequests: 30,
        windowMs: 15 * 60 * 1000,
    });
    if (limited) return limited;
    try {
        const t = prospectsT(request);
        const body = await readBody(request);
        const raw: unknown[] = Array.isArray(body.places) ? body.places : [];
        if (raw.length === 0) return error(t("placesRequired"), 400, { field: "places" });
        if (raw.length > PLACE_CHECK_LIMITS.places)
            return error(
                t("placesTooMany", { count: raw.length, max: PLACE_CHECK_LIMITS.places }),
                400,
                { field: "places" }
            );
        const places = raw.map(place => (typeof place === "string" ? place.trim() : ""));
        if (places.some(place => !place)) return error(t("placeEmpty"), 400, { field: "places" });
        const longest = Math.max(...places.map(place => place.length));
        if (longest > PLACE_CHECK_LIMITS.place)
            return error(
                t("placeTooLong", { count: longest, max: PLACE_CHECK_LIMITS.place }),
                400,
                { field: "places" }
            );
        return json({ places: await checkPlaces(auth.ctx, places) });
    } catch (err) {
        return handleProspectsError("POST places/check", err, request);
    }
}
