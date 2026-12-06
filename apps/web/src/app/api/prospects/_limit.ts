/**
 * A per-person budget for a Prospects route that is refused in the reader's
 * language (`growth.server.errors.rateLimited`, "try again in N minutes")
 * instead of the shared middleware's English. Same buckets as
 * `withRateLimit`: route × limit × caller.
 */
import type { NextResponse } from "next/server";

import { createRateLimiter } from "~/lib/rate-limiter";

import { error, prospectsT } from "./_http";

export interface PersonLimit {
    /** Names the bucket: `prospects-<name>:<user>`. */
    name: string;
    maxRequests: number;
    windowMs: number;
}

/** A 429 when `userId` has used this route's budget, else null (and one request is counted). */
export async function refuseOverLimit(
    request: Request,
    userId: string,
    limit: PersonLimit
): Promise<NextResponse | null> {
    const info = await createRateLimiter({
        maxRequests: limit.maxRequests,
        windowMs: limit.windowMs,
        keyGenerator: () => `prospects-${limit.name}:${userId}`,
    })(request);
    if (info.allowed) return null;
    const retryAfter = info.retryAfter ?? Math.ceil(limit.windowMs / 1000);
    const response = error(
        prospectsT(request)("rateLimited", { minutes: Math.max(1, Math.ceil(retryAfter / 60)) }),
        429,
        { code: "rate_limited", retryAfter }
    );
    response.headers.set("Retry-After", String(retryAfter));
    return response;
}
