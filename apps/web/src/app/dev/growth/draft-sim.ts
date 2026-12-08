/**
 * Stand-ins for the "New segments" flow in the /dev/growth harness:
 * `POST /api/prospects/segments/draft`, `POST /api/prospects/places/check`
 * and `GET /api/workspace/sessions/recent-answers`. No model is called. The
 * draft is canned for the harness's own seller (PickBot, sold to fulfilment
 * operators) and read with a crude rule for anything else, so the review
 * screen can be clicked through without a key. The real routes live under
 * `src/app/api/`.
 */

import type {
    CheckedPlace,
    RecentChatAnswer,
    SegmentDraft,
} from "~/app/employer/tools/growth/prospects/api";

/** The harness seller's "who buys" answer, as Chat might have written it. */
export const SAMPLE_WHO_BUYS = [
    "PickBot sells to mid-sized fulfilment and logistics operators that run their own warehouses: third-party logistics (3PL) providers, e-commerce fulfilment centres, returns processors, and grocery retailers with regional distribution centres.",
    "",
    "Inside each company the head of operations and the warehouse managers choose it, and finance signs off. Start in the Netherlands, Germany and the United Kingdom, where most of your pilots ran. Leave out warehouses with fewer than 50 staff and companies that outsource all of their storage.",
].join("\n");

/** An answer from the same chat that names no buyers. */
export const SAMPLE_PRICING = [
    "PickBot is leased per robot. A typical site starts with six robots on a 24-month lease, with installation and the first month of tuning included.",
    "",
    "Most customers see the lease paid back by fewer picking errors and shorter shifts within the first year.",
].join("\n");

export function recentAnswers(now: number): RecentChatAnswer[] {
    return [
        {
            sessionId: "chat-pickbot",
            messageId: "msg-pricing",
            question: "How do we price PickBot?",
            text: SAMPLE_PRICING,
            createdAt: new Date(now - 4 * 60_000).toISOString(),
        },
        {
            sessionId: "chat-pickbot",
            messageId: "msg-who-buys",
            question: "Who buys PickBot, and where should we look for them?",
            text: SAMPLE_WHO_BUYS,
            createdAt: new Date(now - 6 * 60_000).toISOString(),
        },
    ];
}

const PROFILE_OFFERING = "PickBot: picking robots that work alongside warehouse staff.";

/** A canned reading of the harness's own answer; a crude one for anything else. */
export function draftFor(text: string): SegmentDraft {
    const lower = text.toLowerCase();
    if (lower.includes("pickbot sells to")) {
        return {
            segments: [
                {
                    name: "Third-party logistics",
                    kinds: ["third-party logistics providers", "3pl providers"],
                },
                { name: "E-commerce fulfilment", kinds: ["e-commerce fulfilment centres"] },
                { name: "Returns processing", kinds: ["returns processors"] },
                {
                    name: "Grocery distribution",
                    kinds: ["grocery retailers with regional distribution centres"],
                },
            ],
            offering: PROFILE_OFFERING,
            offeringSource: "profile",
            usedBy: "the head of operations and warehouse managers, with finance signing off",
            notFit: "Warehouses with fewer than 50 staff, and companies that outsource all of their storage.",
            places: ["Netherlands", "Germany", "United Kingdom"],
            notKept: ["where your pilots ran"],
        };
    }
    // Anything else: the list after "sells to" / "customers are", if there is one.
    const match = /(?:sells? to|customers are|buyers are|buy from us:?)\s+([^.]+)/i.exec(text);
    const kinds = match
        ? match[1]!
              .split(/,|\band\b|;/)
              .map(s => s.replace(/^(?:mid-sized|large|small)\s+/i, "").trim())
              .filter(s => s.length > 2)
              .slice(0, 6)
        : [];
    return {
        segments: kinds.map(kind => ({
            name: kind.charAt(0).toUpperCase() + kind.slice(1, 40),
            kinds: [kind.toLowerCase()],
        })),
        offering: PROFILE_OFFERING,
        offeringSource: "profile",
        usedBy: null,
        notFit: null,
        places: [],
        notKept: [],
    };
}

/** What the harness "geocoder" knows. Keys are lower case. */
const PLACES = new Map<string, Omit<CheckedPlace, "input">>([
    ["netherlands", { status: "ok", label: "Netherlands", territory: { country: "NL" } }],
    ["germany", { status: "ok", label: "Germany", territory: { country: "DE" } }],
    ["united kingdom", { status: "ok", label: "United Kingdom", territory: { country: "GB" } }],
    ["uk", { status: "ok", label: "United Kingdom", territory: { country: "GB" } }],
    ["belgium", { status: "ok", label: "Belgium", territory: { country: "BE" } }],
    ["france", { status: "ok", label: "France", territory: { country: "FR" } }],
    [
        "rotterdam",
        {
            status: "ok",
            label: "Rotterdam, Netherlands",
            territory: { country: "NL", region: "Rotterdam" },
        },
    ],
    [
        "hamburg",
        {
            status: "ok",
            label: "Hamburg, Germany",
            territory: { country: "DE", region: "Hamburg" },
        },
    ],
    [
        "fda",
        {
            status: "weak",
            label: "Tchien, Liberia",
            territory: { country: "LR", region: "Tchien" },
        },
    ],
]);

export function checkPlacesFor(places: string[]): CheckedPlace[] {
    return places.map(input => {
        const known = PLACES.get(input.trim().toLowerCase());
        return known
            ? { input, ...known }
            : { input, status: "notFound", label: null, territory: null };
    });
}
