import type { MarketingPlatform } from "../../platform-profiles";
import type { PublishResult } from "../types";

/**
 * A create the network may have carried out without saying so: a 5xx, a
 * dropped connection or an unreadable success. Neither X nor Reddit takes an
 * idempotency key, so sending it again could post twice. It becomes a plain,
 * non-retryable failure that asks a person to look first (the wording the
 * LinkedIn and Bluesky clients use).
 */
export function unconfirmed(
    platform: MarketingPlatform,
    label: string,
    detail: string
): PublishResult {
    return {
        success: false,
        platform,
        error: `${label} did not confirm the post, so it may have gone out. Check the account before publishing again. (${detail})`,
    };
}
