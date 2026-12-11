/**
 * Prospects — client contract for `/api/prospects/*`.
 *
 * This is the shape the UI is built against. Today the only implementation
 * is the in-memory simulator behind `/dev/prospects`; the real routes land
 * with the pipeline reframe and must answer with these exact JSON shapes.
 * Every DTO is the user's vocabulary (segment, company, person, deal, source,
 * run), never the pipeline's.
 *
 * Text the server composes travels twice: in English (`label`, `detail`, …)
 * for every API reader, and as a `…Copy` — a message key and its values —
 * that the screens word in the reader's language (`useCopyText` in
 * `../_lib/copy`). A screen falls back to the English when a copy is absent.
 */

import type { Copy } from "~/i18n/copy";
import type { RunSize } from "~/lib/prospects/run-size";

export type { Copy, RunSize };

export type SalesStage =
    | "lead"
    | "qualified"
    | "contacted"
    | "meeting"
    | "proposal"
    | "negotiating"
    | "won"
    | "lost"
    | "nurture";

/**
 * How far a person can be emailed. `none`: research found the person (a
 * decision maker the company's own pages name) but no address yet, so
 * outreach passes them by.
 */
export type EmailStatusKind = "verified" | "found" | "generic" | "guess" | "none";

export type CompaniesView = "all" | "new" | "highfit" | "uncontacted" | "excluded";
export type CompaniesSort = "fit" | "activity" | "name";

export interface SegmentCounts {
    companies: number;
    people: number;
    deals: number;
    sources: number;
}

export interface SegmentSummary {
    id: string;
    name: string;
    subtitle: string;
    /** "Fulfilment operators in NL, DE and the UK" — the headline on Home. */
    headline: string;
    status: "draft" | "confirmed";
    counts: SegmentCounts;
    /**
     * What `subtitle` and `headline` are made of, for the screen to word:
     * each buyer type as a copy, and the ISO country codes. `worldwide` is
     * set when the segment has no territory (it looks anywhere), and
     * `countries` is empty then.
     */
    words?: { kinds: Copy[]; countries: string[]; worldwide?: boolean };
}

export interface SegmentField {
    key: string;
    label: string;
    value: string | string[];
    /** Where the value came from, in words: "from company profile". */
    sources: string[];
    editable: boolean;
    labelCopy?: Copy;
    /** One per source, same order. */
    sourcesCopy?: Copy[];
    /**
     * A worded value: one copy, or one per list item. On an editable field
     * only where the English value reads back as typed (Where's "Worldwide").
     */
    valueCopy?: Copy | Copy[];
}

export interface SegmentDto extends SegmentSummary {
    derivedAt: string;
    confirmedAt: string | null;
    basis: { documents: number; hasProfile: boolean };
    fields: SegmentField[];
}

export type SourceKind = "api" | "recipe" | "signal";

export interface SourceRow {
    id: string;
    label: string;
    kind: SourceKind;
    description: string;
    enabled: boolean;
    /** False when a required key is missing from the environment. */
    available: boolean;
    requires: string | null;
    cost: string;
    /** True when the switch is not available yet (settings arrive with the source registry). */
    locked?: boolean;
    lastYield: {
        found: number;
        newCompanies: number;
        cost: string;
        at: string;
        costCopy?: Copy;
    } | null;
    labelCopy?: Copy;
    descriptionCopy?: Copy;
    costCopy?: Copy;
}

export type SourceStatus = "ok" | "degraded" | "failed" | "skipped" | "off";

export interface SourceYield {
    sourceId: string;
    label: string;
    kind: SourceKind;
    found: number;
    /** Null when the backend cannot attribute new companies or deals to a source yet. */
    newCompanies: number | null;
    inDeals: number | null;
    status: SourceStatus;
    detail: string | null;
    labelCopy?: Copy;
    detailCopy?: Copy | null;
}

export interface FoundVia {
    sourceId: string;
    label: string;
    kind: SourceKind;
    url: string | null;
    at: string;
    labelCopy?: Copy;
}

export interface CompanyRow {
    id: string;
    name: string;
    domain: string | null;
    hq: string;
    country: string;
    sizeBand: string | null;
    archetype: string;
    /** The profile's first sentence, for triage without opening. */
    why: string;
    /** The company's own share image and icon, from its homepage (https); null before research. */
    imageUrl?: string | null;
    iconUrl?: string | null;
    fit: number | null;
    fitThreshold: number;
    /** Why the fit check ruled it out (its score is then 0); null when it was not. */
    ruledOut?: string | null;
    stage: SalesStage;
    staleDays: number | null;
    people: number;
    lastActivityAt: string | null;
    foundVia: FoundVia[];
    isNew: boolean;
    excluded: boolean;
    excludedReason: string | null;
    /** Set when `why` is the server's own words rather than the profile's. */
    whyCopy?: Copy | null;
    excludedReasonCopy?: Copy | null;
}

export interface EvidenceItem {
    n: number;
    title: string;
    url: string;
    host: string;
    quote: string;
    sourceId: string | null;
}

export interface Claim {
    text: string;
    cites: number[];
    /** Set when the sentence is the server's (a profile's own summary has none). */
    copy?: Copy;
}

export interface Signal {
    /** A short date in the server's locale; `at` is the instant, for the screen to format. */
    when: string;
    text: string;
    cites: number[];
    at?: string;
    copy?: Copy;
}

export interface PersonRow {
    id: string;
    companyId: string;
    companyName: string;
    name: string;
    initials: string;
    title: string;
    seniority: string;
    email: string | null;
    emailStatus: EmailStatusKind;
    source: string;
    sourceUrl: string | null;
    /** Set when the person's company is excluded; outreach is refused. */
    blockedReason: string | null;
    nameCopy?: Copy | null;
    titleCopy?: Copy | null;
    sourceCopy?: Copy | null;
    blockedReasonCopy?: Copy | null;
}

export interface StageMove {
    stage: SalesStage;
    /** Null when the move is allowed; otherwise why it is not. */
    reason: string | null;
    reasonCopy?: Copy | null;
}

export interface DealDto {
    id: string;
    companyId: string;
    stage: SalesStage;
    ownerName: string | null;
    /** True when the owner is the person reading; `ownerName` is then "You". */
    ownerIsViewer?: boolean;
    ownerInitials: string | null;
    nextStep: string | null;
    nextStepAt: string | null;
    stageChangedAt: string;
    lastActivityAt: string | null;
    staleDays: number | null;
    allowedMoves: StageMove[];
}

export interface DealRow extends DealDto {
    companyName: string;
    domain: string | null;
    fit: number | null;
    fitThreshold: number;
}

export interface FitBreakdown {
    archetype: [number, number];
    size: [number, number];
    geography: [number, number];
    signals: [number, number];
    disqualifiers: string[];
}

/** A way to reach a company that is not an email address, from its profile. */
export interface ContactRoute {
    id: string;
    /** `phone`: `href` is a `tel:` link; `page`: an https URL to open; `text`: words only. */
    kind: "phone" | "page" | "text";
    /** What research called the route ("Phone", "Contact page", "chartering desk"). */
    label: string;
    /** The number, address or words as found. */
    value: string;
    href: string | null;
    /** Evidence rows (`EvidenceItem.n`) the route was found in. */
    cites: number[];
    /** Set for the routes the site reader names (phone, contact page or form). */
    labelCopy?: Copy | null;
}

/** A decision maker known only by title ("Head of Chartering"), with its evidence. */
export interface DecisionTitle {
    title: string;
    cites: number[];
}

export interface CompanyDetail extends Omit<CompanyRow, "people"> {
    about: Claim[];
    whyFit: Claim[];
    openQuestions: string[];
    signals: Signal[];
    evidence: EvidenceItem[];
    /** Every route that is not an email: phone numbers, contact pages and forms, named desks. */
    otherRoutes: ContactRoute[];
    /** Who would decide, where research found a title and no name (named ones are `people`). */
    whoDecides: DecisionTitle[];
    /** Published mailboxes, then decision makers named on the company's own pages (status `none`). */
    people: PersonRow[];
    deal: DealDto;
    fitBreakdown: FitBreakdown | null;
    profileDocumentTitle: string | null;
    profiledAt: string | null;
}

/**
 * What a to-do item says, as data, so the screen words it in the reader's
 * language (`growth.prospects.home.todoItems`). `title`, `detail` and the
 * action label stay English for every other reader of the API.
 */
export type TodoCopy =
    | { key: "review"; count: number; highFit: boolean }
    | { key: "due"; steps: { name: string; nextAction: string | null }[] }
    | { key: "stale"; deals: { name: string; days: number }[] };

export interface TodoItem {
    id: string;
    title: string;
    detail: string;
    action: { label: string; href: string };
    copy?: TodoCopy;
}

export interface HomeDto {
    segment: SegmentSummary;
    lastRunAt: string | null;
    todo: TodoItem[];
    funnel: Array<{ stage: SalesStage; count: number }>;
    medianDays: { from: SalesStage; to: SalesStage; days: number } | null;
    yield: SourceYield[];
    fresh: CompanyRow[];
}

export type RunStatus = "queued" | "running" | "completed" | "failed" | "stopped";
export type StepStatus = "done" | "running" | "waiting" | "skipped" | "failed";

export interface RunStep {
    id: string;
    label: string;
    detail: string | null;
    status: StepStatus;
    /** Right-aligned figure: "41 found · 9 new", "1 min 40 s". */
    right: string | null;
    children?: RunStep[];
    labelCopy?: Copy;
    detailCopy?: Copy | null;
    rightCopy?: Copy | null;
}

/** How the next run will execute: live providers, or public directories when no key is configured. */
export type NextRunMode = "live" | "keyless";

export interface RunDto {
    id: string;
    segmentId: string;
    status: RunStatus;
    startedAt: string;
    completedAt: string | null;
    steps: RunStep[];
    spend: { usd: number; usdCap: number; credits: number };
    caps: string;
    capsCopy?: Copy;
    summary: {
        found: number;
        newCompanies: number;
        profiled: number;
        people: number;
        durationMs: number;
        sources: SourceYield[];
    } | null;
    errorMessage: string | null;
}

export interface OutreachResult {
    campaignId: string;
    people: number;
    skipped: Array<{ personId: string; reason: string; reasonCopy?: Copy }>;
}

export interface NewSegmentInput {
    /**
     * "partners" (default): buyers of what you sell. "companies": companies
     * matching a description, held in `offering`.
     */
    intent?: "partners" | "companies";
    name: string;
    /** What you sell, in your words; for "companies", the description of the companies wanted. */
    offering: string;
    /** Who buys it: the kinds of companies to look for ("restaurants", "coffee roasters"). */
    industries: string[];
    /** ISO-3166 alpha-2 codes. */
    countries?: string[];
    /**
     * Places as people write them: "Baltimore, MD, USA", "Netherlands", or
     * "Worldwide" to look anywhere. A place the geocoder cannot find is
     * refused with 400 and `{ field: "places" }`.
     */
    places?: string[];
}

/** POST /api/prospects/segments/draft — turn a pasted text or a Chat answer into segments. */
export interface SegmentDraftInput {
    /** The text that says who buys (a Chat answer, a page of a plan, an email). Up to 20,000 characters. */
    text: string;
    /**
     * Other answers from the same chat, for "what you sell" when the text
     * itself doesn't say. Up to 20,000 characters.
     */
    context?: string;
}

/** One kind of buyer found in the text; each becomes its own segment. */
export interface DraftedSegment {
    /** Short, as the text names it: "Returns processing". Becomes the segment's name. */
    name: string;
    /** The kinds of companies to look for, in the text's words. At least one. */
    kinds: string[];
}

export interface SegmentDraft {
    /** Empty when the text names no buyers. */
    segments: DraftedSegment[];
    /** What the seller sells, one or two sentences; null when neither the text nor the profile says. */
    offering: string | null;
    /** Where `offering` came from. */
    offeringSource: "text" | "context" | "profile" | null;
    /** Who inside a buying company uses or decides ("operations, chartering, legal…"); null when the text doesn't say. */
    usedBy: string | null;
    /** Who to leave out, from what the text says (size, exposure, explicit exclusions); null when it says nothing. */
    notFit: string | null;
    /** Places the text names, as written. Often empty. */
    places: string[];
    /** Short notes on what the text says that no segment field keeps ("the priority order"). */
    notKept: string[];
}

/** POST /api/prospects/places/check — look each place up once, before anything is created. */
export interface PlaceCheckInput {
    /** Up to 20 places, each up to 128 characters, as people write them. */
    places: string[];
}

export interface CheckedPlace {
    /** As typed. */
    input: string;
    /**
     * "ok": found and recognisably the same place. "weak": the lookup's best
     * match shares no word with what was typed ("fda" → Tchien, Liberia).
     * "notFound": nothing matched.
     */
    status: "ok" | "weak" | "notFound";
    /** What it was found as ("Tchien, Liberia"); null when not found. */
    label: string | null;
    /** ISO-3166 alpha-2 country, plus a region when the place is smaller than a country. */
    territory: { country: string; region?: string } | null;
}

/** POST /api/prospects/segments/batch — create several segments at once from a reviewed draft. */
export interface SegmentBatchInput {
    /** Shared by every segment. Up to 4,000 characters. */
    offering: string;
    /** Shared "Not a fit"; up to 4,000 characters. */
    notFit?: string;
    /** Checked places (from /places/check), 1–20; never looked up again. */
    territories: Array<{ country: string; region?: string }>;
    /** 1–12 segments; each name up to 256 characters, 1–20 kinds of up to 128 characters. */
    segments: Array<{ name: string; kinds: string[] }>;
}

/** GET /api/workspace/sessions/recent-answers — the reader's own recent Chat answers, newest first. */
export interface RecentChatAnswer {
    sessionId: string;
    messageId: string;
    /** The question it answered, when there is one. */
    question: string | null;
    /** The answer's Markdown. */
    text: string;
    createdAt: string;
}

/** A first segment drafted from the company's own profile, for the setup form. */
export interface SegmentSuggestion {
    /** The company's description, as a start for "what you sell". */
    offering: string;
    /** Where the company is ("Baltimore, United States"), the default place to look. */
    place: string | null;
    /** What the draft came from, so the form can say so. */
    basis: { profile: boolean; headquarters: boolean };
}

// ─── Client ─────────────────────────────────────────────────────────────────

export class ProspectsApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly body: unknown,
        /**
         * True when the message is this client's own "Request failed" rather
         * than the server's sentence, so a screen can say it in the reader's
         * language instead (`useErrorText` in ~/lib/tools/errorText).
         */
        readonly generated = false
    ) {
        super(message);
        this.name = "ProspectsApiError";
    }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, {
        ...init,
        headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    const text = await response.text();
    let body: unknown = null;
    if (text) {
        try {
            body = JSON.parse(text);
        } catch {
            body = text;
        }
    }
    if (!response.ok) {
        const server =
            body && typeof body === "object" && "error" in body && typeof body.error === "string"
                ? body.error
                : null;
        throw new ProspectsApiError(
            server ?? `Request failed (${response.status})`,
            response.status,
            body,
            server === null
        );
    }
    return body as T;
}

const q = (params: Record<string, string | undefined>) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value) search.set(key, value);
    const s = search.toString();
    return s ? `?${s}` : "";
};

export const prospectsApi = {
    segments: () => call<{ segments: SegmentSummary[] }>("/api/prospects/segments"),
    segment: (id: string) => call<{ segment: SegmentDto }>(`/api/prospects/segments/${id}`),
    confirmSegment: (id: string) =>
        call<{ segment: SegmentDto }>(`/api/prospects/segments/${id}/confirm`, { method: "POST" }),
    deriveSegment: (id: string) =>
        call<{ segment: SegmentDto }>(`/api/prospects/segments/${id}/derive`, { method: "POST" }),
    createSegment: (input: NewSegmentInput) =>
        call<{ segment: SegmentDto }>("/api/prospects/segments", {
            method: "POST",
            body: JSON.stringify(input),
        }),
    segmentSuggestion: () =>
        call<{ suggestion: SegmentSuggestion }>("/api/prospects/segments/suggestion"),
    draftSegments: (input: SegmentDraftInput) =>
        call<{ draft: SegmentDraft }>("/api/prospects/segments/draft", {
            method: "POST",
            body: JSON.stringify(input),
        }),
    checkPlaces: (input: PlaceCheckInput) =>
        call<{ places: CheckedPlace[] }>("/api/prospects/places/check", {
            method: "POST",
            body: JSON.stringify(input),
        }),
    createSegments: (input: SegmentBatchInput) =>
        call<{ segments: SegmentDto[] }>("/api/prospects/segments/batch", {
            method: "POST",
            body: JSON.stringify(input),
        }),
    recentChatAnswers: () =>
        call<{ answers: RecentChatAnswer[] }>("/api/workspace/sessions/recent-answers"),
    patchSegment: (id: string, fields: Record<string, string | string[]>) =>
        call<{ segment: SegmentDto }>(`/api/prospects/segments/${id}`, {
            method: "PATCH",
            body: JSON.stringify({ fields }),
        }),

    home: (segmentId: string) => call<HomeDto>(`/api/prospects/home${q({ segmentId })}`),

    companies: (params: {
        segmentId: string;
        view?: CompaniesView;
        q?: string;
        sort?: CompaniesSort;
    }) =>
        call<{ companies: CompanyRow[]; counts: Record<CompaniesView, number> }>(
            `/api/prospects/companies${q({
                segmentId: params.segmentId,
                view: params.view,
                q: params.q,
                sort: params.sort,
            })}`
        ),
    company: (id: string) => call<{ company: CompanyDetail }>(`/api/prospects/companies/${id}`),
    setExcluded: (ids: string[], excluded: boolean) =>
        call<{ updated: number }>("/api/prospects/companies/exclude", {
            method: "POST",
            body: JSON.stringify({ ids, excluded }),
        }),

    patchDeal: (
        id: string,
        patch: Partial<Pick<DealDto, "stage" | "ownerName" | "nextStep" | "nextStepAt">>
    ) =>
        call<{ deal: DealDto }>(`/api/prospects/deals/${id}`, {
            method: "PATCH",
            body: JSON.stringify(patch),
        }),
    deals: (segmentId: string) =>
        call<{ deals: DealRow[] }>(`/api/prospects/deals${q({ segmentId })}`),

    people: (params: { segmentId: string; q?: string; status?: EmailStatusKind }) =>
        call<{ people: PersonRow[] }>(
            `/api/prospects/people${q({
                segmentId: params.segmentId,
                q: params.q,
                status: params.status,
            })}`
        ),
    /**
     * People first; companies as the fallback for backends that do not have
     * people yet (they pick the best public mailbox per company).
     */
    outreach: (input: { personIds?: string[]; companyIds?: string[] }) =>
        call<OutreachResult>("/api/prospects/outreach", {
            method: "POST",
            body: JSON.stringify(input),
        }),

    runs: (segmentId: string) =>
        call<{ runs: RunDto[]; nextMode?: NextRunMode }>(`/api/prospects/runs${q({ segmentId })}`),
    run: (id: string) => call<{ run: RunDto }>(`/api/prospects/runs/${id}`),
    /** `size`: how many companies the run shortlists and profiles (25 when absent). */
    startRun: (segmentId: string, options: { sample?: boolean; size?: RunSize } = {}) =>
        call<{ run: RunDto }>("/api/prospects/runs", {
            method: "POST",
            body: JSON.stringify({ segmentId, ...options }),
        }),
    stopRun: (id: string) =>
        call<{ run: RunDto }>(`/api/prospects/runs/${id}/stop`, { method: "POST" }),

    sources: (segmentId: string) =>
        call<{ sources: SourceRow[] }>(`/api/prospects/sources${q({ segmentId })}`),
    setSourceEnabled: (id: string, enabled: boolean, segmentId: string) =>
        call<{ source: SourceRow }>(`/api/prospects/sources/${id}${q({ segmentId })}`, {
            method: "PATCH",
            body: JSON.stringify({ enabled }),
        }),
};

export type ProspectsApi = typeof prospectsApi;
