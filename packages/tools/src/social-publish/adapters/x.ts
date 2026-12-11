import { getPlatformProfile } from "../../platform-profiles";
import { getTwitterBearerToken } from "../config";
import type { PublishAdapter, PublishResult } from "../types";
import { unconfirmed } from "./unconfirmed";

export const xAdapter: PublishAdapter = {
    platform: "x",
    async publish({ message }): Promise<PublishResult> {
        const token = getTwitterBearerToken();
        if (!token) {
            return { success: false, platform: "x", error: "Twitter credentials not configured" };
        }

        const limit = getPlatformProfile("x").hardCharLimit!;
        let response: Response;
        try {
            response = await fetch("https://api.twitter.com/2/tweets", {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ text: message.slice(0, limit) }),
            });
        } catch (err) {
            // The request may have reached X before the connection dropped.
            return unconfirmed("x", "X", err instanceof Error ? err.message : "Unknown error");
        }

        try {
            if (!response.ok) {
                const errText = await response.text().catch(() => "");
                const error = `Twitter API ${response.status}: ${errText}`;
                // A 429 is a clean refusal; a 5xx may come after X created the
                // tweet, and X takes no idempotency key, so never resend it.
                if (response.status >= 500) return unconfirmed("x", "X", error);
                return {
                    success: false,
                    platform: "x",
                    error,
                    retryable: response.status === 429 || undefined,
                };
            }

            const data = (await response.json()) as { data?: { id?: string } };
            const tweetId = data.data?.id;
            return {
                success: true,
                platform: "x",
                postId: tweetId,
                postUrl: tweetId ? `https://twitter.com/i/status/${tweetId}` : undefined,
            };
        } catch (err) {
            // X answered 2xx: the tweet exists even though its id is unreadable.
            return unconfirmed("x", "X", err instanceof Error ? err.message : "Unknown error");
        }
    },
};
