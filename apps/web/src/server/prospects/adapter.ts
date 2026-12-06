/**
 * Prospects over today's Distribution data: pure mappings from the pipeline's
 * records (programs, partner organisations, relationships, evidence, runs) to
 * the Prospects contract in `~/app/employer/tools/growth/prospects/api`.
 *
 * Stages are stored in the funnel's own words (lead … won, lost, nurture),
 * so a deal's stage passes straight through. It never invents data
 * the backend does not have: people are the dossier's public mailboxes,
 * sources are the ones the gather stage really has, and figures the backend
 * cannot attribute are null rather than zero.
 *
 * Every sentence it writes goes out twice: the English field API readers
 * have always had, and a `…Copy` (`growth.server.*`) the screens word in the
 * reader's language.
 */
import type { PartnerListItem } from "@launchstack/pipelines/distribution/db";
import {
    ALLOWED_TRANSITIONS,
    IN_MOTION_STAGES,
    STAGE_ORDER,
    stageRequirements,
} from "@launchstack/pipelines/distribution/stages";
import { cleanCompanyText } from "@launchstack/pipelines/distribution/company-text";
import {
    CUSTOMER_KIND,
    MAX_CUSTOMER_DOMAINS,
    RELATIONSHIP_STAGES,
    RUN_STATUSES,
    SOURCE_IDS,
    TERMINAL_STAGES,
    isWorldwide,
    type EvidenceRecord,
    type PartnerOrgRecord,
    type ProgramRecord,
    type RelationshipEventRecord,
    type RelationshipRecord,
    type RelationshipStage,
    type RunRecord,
    type RunSummary,
    type SourceCount,
} from "@launchstack/pipelines/distribution/types";
import { normalizeDomain } from "@launchstack/tools/org-resolver";
import type { SearchSetupView } from "@launchstack/tools/web-research";

import type {
    Claim,
    Copy,
    CompaniesSort,
    CompaniesView,
    CompanyDetail,
    CompanyRow,
    ContactRoute,
    DealDto,
    DecisionTitle,
    EvidenceItem,
    FitBreakdown,
    FoundVia,
    PersonRow,
    RunDto,
    RunStep,
    SalesStage,
    SegmentDto,
    SegmentField,
    SegmentSummary,
    Signal,
    SourceRow,
    SourceYield,
    StageMove,
    StepStatus,
} from "~/app/employer/tools/growth/prospects/api";
import { copy } from "~/i18n/copy";

import { segmentKinds } from "./segment-kinds";

export const FIT_THRESHOLD = 70;
const DAY = 86_400_000;

// ── Stages ────────────────────────────────────────────────────────────────

/** The stored stages are the sales stages; this fails to compile if they drift apart. */
const SAME_VOCABULARY: [SalesStage] extends [RelationshipStage]
    ? [RelationshipStage] extends [SalesStage]
        ? true
        : never
    : never = true;
void SAME_VOCABULARY;

export const SALES_STAGES: SalesStage[] = [...RELATIONSHIP_STAGES];

const STAGE_WORD: Record<SalesStage, string> = {
    lead: "Lead",
    qualified: "Qualified",
    contacted: "Contacted",
    meeting: "Meeting",
    proposal: "Proposal",
    negotiating: "Negotiating",
    won: "Won",
    lost: "Not a fit",
    nurture: "Nurture",
};

const IN_MOTION = new Set<SalesStage>(IN_MOTION_STAGES);

export const REQUIREMENT_WORDS: Record<string, string> = {
    owner_required: "Needs an owner",
    next_action_required: "Needs a next step",
    agreement_required: "Needs an agreement recorded in Distribution",
    stage_changed_concurrently: "Someone else moved this deal just now",
};

/** A stage requirement in plain words, as a copy; null for a code without words. */
export function requirementCopy(code: string): Copy | null {
    switch (code) {
        case "owner_required":
            return copy("growth.server.requirements.ownerRequired");
        case "next_action_required":
            return copy("growth.server.requirements.nextActionRequired");
        case "agreement_required":
            return copy("growth.server.requirements.agreementRequired");
        case "stage_changed_concurrently":
            return copy("growth.server.requirements.changedConcurrently");
        default:
            return null;
    }
}

/** Why a move is refused, in English and as a copy; null when it is allowed. */
export function moveRefusal(
    rel: Pick<RelationshipRecord, "stage" | "ownerUserId" | "nextAction">,
    hasAgreement: boolean,
    to: SalesStage
): { reason: string; copy: Copy | null } | null {
    const current = rel.stage;
    if (to === current)
        return { reason: "Current stage", copy: copy("growth.server.moves.currentStage") };
    if (!ALLOWED_TRANSITIONS[current].includes(to)) {
        if (current === "won")
            return { reason: "Won deals stay won", copy: copy("growth.server.moves.wonStaysWon") };
        const rank = STAGE_ORDER.indexOf(current);
        if (rank >= 0 && STAGE_ORDER.includes(to) && STAGE_ORDER.indexOf(to) < rank)
            return {
                reason: "Move back one stage at a time",
                copy: copy("growth.server.moves.backOneStage"),
            };
        const nextForward = ALLOWED_TRANSITIONS[current].find(
            s => STAGE_ORDER.indexOf(s) > rank && !TERMINAL_STAGES.has(s)
        );
        return nextForward
            ? {
                  reason: `Move to ${STAGE_WORD[nextForward]} first`,
                  copy: copy("growth.server.moves.moveFirst", { stage: nextForward }),
              }
            : {
                  reason: `Not available from ${STAGE_WORD[current]}`,
                  copy: copy("growth.server.moves.notAvailableFrom", { stage: current }),
              };
    }
    const missing = stageRequirements(to, {
        ownerUserId: rel.ownerUserId,
        nextAction: rel.nextAction,
        hasAgreement,
    });
    if (missing.length === 0) return null;
    const code = missing[0]!.code;
    return { reason: REQUIREMENT_WORDS[code] ?? missing[0]!.message, copy: requirementCopy(code) };
}

export function moveReason(
    rel: Pick<RelationshipRecord, "stage" | "ownerUserId" | "nextAction">,
    hasAgreement: boolean,
    to: SalesStage
): string | null {
    return moveRefusal(rel, hasAgreement, to)?.reason ?? null;
}

export function allowedMoves(
    rel: Pick<RelationshipRecord, "stage" | "ownerUserId" | "nextAction">,
    hasAgreement: boolean
): StageMove[] {
    return SALES_STAGES.map(stage => {
        const refusal = moveRefusal(rel, hasAgreement, stage);
        return { stage, reason: refusal?.reason ?? null, reasonCopy: refusal?.copy ?? null };
    });
}

// ── Small helpers ─────────────────────────────────────────────────────────

export function initials(name: string): string {
    const parts = name.split(/[\s.@_-]+/).filter(Boolean);
    if (parts.length === 0) return "•";
    return parts
        .slice(0, 2)
        .map(w => w[0]!.toUpperCase())
        .join("");
}

export function ownerName(
    rel: Pick<RelationshipRecord, "ownerUserId">,
    viewerId: string
): string | null {
    if (!rel.ownerUserId) return null;
    return rel.ownerUserId === viewerId ? "You" : rel.ownerUserId;
}

export function staleDays(
    item: Pick<PartnerListItem, "relationship" | "stale">,
    now = new Date()
): number | null {
    if (!item.stale) return null;
    const last = item.relationship.lastActivityAt ?? item.relationship.stageChangedAt;
    return Math.max(1, Math.floor((now.getTime() - last.getTime()) / DAY));
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function hostOf(url: string): string {
    return url
        .replace(/^https?:\/\//, "")
        .split("?")[0]!
        .replace(/\/$/, "");
}

const GENERIC_LOCAL =
    /^(info|sales|hello|contact|office|purchasing|einkauf|import|export|mail|team|support|admin|kontakt|verkoop|inkoop)$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isExcluded(
    org: Pick<PartnerOrgRecord, "domain">,
    rel: Pick<RelationshipRecord, "stage">,
    excludedDomains: ReadonlySet<string>
): boolean {
    return rel.stage === "lost" && org.domain !== null && excludedDomains.has(org.domain);
}

// ── Evidence and claims ───────────────────────────────────────────────────

export function numberEvidence(evidence: EvidenceRecord[]): {
    items: EvidenceItem[];
    numberOf: (id: number) => number | null;
} {
    const sorted = [...evidence].sort((a, b) => a.id - b.id);
    const map = new Map<number, number>();
    const items = sorted.map((e, i) => {
        map.set(e.id, i + 1);
        return {
            n: i + 1,
            title: e.claim.length > 90 ? `${e.claim.slice(0, 87)}…` : e.claim,
            url: e.sourceUrl,
            host: hostOf(e.sourceUrl),
            quote: e.quote ?? e.claim,
            sourceId: null,
        };
    });
    return { items, numberOf: id => map.get(id) ?? null };
}

function cites(ids: number[], numberOf: (id: number) => number | null): number[] {
    return [...new Set(ids.map(numberOf).filter((n): n is number => n !== null))].sort(
        (a, b) => a - b
    );
}

export function profileClaims(
    rel: RelationshipRecord,
    evidence: EvidenceRecord[],
    /** The company's name, so a summary that repeats it as a heading reads cleanly. */
    orgName: string | null = null
): { about: Claim[]; whyFit: Claim[]; openQuestions: string[]; evidence: EvidenceItem[] } {
    const { items, numberOf } = numberEvidence(evidence);
    const d = rel.dossier;
    const about: Claim[] = [];
    if (d) {
        about.push({ text: cleanCompanyText(d.summary, orgName), cites: [] });
        if (d.brandsCarried.length > 0) {
            const list = d.brandsCarried.map(b => b.brand).join(", ");
            about.push({
                text: `Carries ${list}.`,
                cites: cites(
                    d.brandsCarried.flatMap(b => b.evidenceIds),
                    numberOf
                ),
                copy: copy("growth.server.claims.carries", { list }),
            });
        }
        if (d.territories.length > 0) {
            const list = d.territories.map(t => t.territory).join(", ");
            about.push({
                text: `Active in ${list}.`,
                cites: cites(
                    d.territories.flatMap(t => t.evidenceIds),
                    numberOf
                ),
                copy: copy("growth.server.claims.activeIn", { list }),
            });
        }
        if (d.retailCoverage.length > 0) {
            const list = d.retailCoverage.map(r => r.account).join(", ");
            about.push({
                text: `Sells into ${list}.`,
                cites: cites(
                    d.retailCoverage.flatMap(r => r.evidenceIds),
                    numberOf
                ),
                copy: copy("growth.server.claims.sellsInto", { list }),
            });
        }
        if (d.certifications.length > 0) {
            const list = d.certifications.map(c => c.certification).join(", ");
            about.push({
                text: `Certified: ${list}.`,
                cites: cites(
                    d.certifications.flatMap(c => c.evidenceIds),
                    numberOf
                ),
                copy: copy("growth.server.claims.certified", { list }),
            });
        }
    }
    const whyFit: Claim[] = [];
    if (rel.fitRationale) whyFit.push({ text: rel.fitRationale, cites: [] });
    for (const flag of rel.riskFlags)
        whyFit.push({ text: `Risk: ${flag}`, cites: [], copy: riskCopy(flag) });
    if (rel.screening?.status === "flagged") {
        const names = rel.screening.flags?.map(f => f.matchedName).join(", ");
        whyFit.push({
            text: `Risk: compliance screening flagged ${names ?? "a match"} (advisory).`,
            cites: [],
            copy:
                names === undefined
                    ? copy("growth.server.claims.screeningFlaggedMatch")
                    : copy("growth.server.claims.screeningFlagged", { names }),
        });
    }
    return { about, whyFit, openQuestions: d?.openQuestions ?? [], evidence: items };
}

/**
 * The scorer's fixed risk flags (`deriveRiskFlags` in the pipeline) in words;
 * a flag the dossier wrote is quoted as it is.
 */
const RISK_COPY: Record<string, Copy> = {
    "no evidence recorded": copy("growth.server.claims.riskNoEvidence"),
    "thin evidence": copy("growth.server.claims.riskThinEvidence"),
    "research budget exhausted": copy("growth.server.claims.riskBudget"),
    "role not confirmed": copy("growth.server.claims.riskRole"),
};

function riskCopy(flag: string): Copy {
    return RISK_COPY[flag] ?? copy("growth.server.claims.risk", { flag });
}

const SIGNAL_TYPES = new Set([
    "researched",
    "meeting",
    "reply_logged",
    "document_shared",
    "agreement_signed",
    "imported",
]);

export function signalsFromEvents(events: RelationshipEventRecord[]): Signal[] {
    const text = (v: unknown) => (typeof v === "string" && v ? v : null);
    const scalar = (v: unknown, fallback = "?") =>
        typeof v === "number" ? String(v) : typeof v === "string" && v ? v : fallback;
    return events
        .filter(e => SIGNAL_TYPES.has(e.type))
        .slice(0, 6)
        .map(e => {
            const p = e.payload;
            const when = e.occurredAt.toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
            });
            const at = e.occurredAt.toISOString();
            switch (e.type) {
                case "researched": {
                    const fit = scalar(p.fitScore);
                    const evidence = scalar(p.evidence, "0");
                    return {
                        when,
                        at,
                        text: `Researched: fit ${fit}, ${evidence} pieces of evidence`,
                        cites: [],
                        copy: copy("growth.server.signals.researched", { fit, evidence }),
                    };
                }
                case "meeting": {
                    const summary = text(p.summary);
                    return {
                        when,
                        at,
                        text: `Meeting${summary ? `: ${summary}` : ""}`,
                        cites: [],
                        copy: summary
                            ? copy("growth.server.signals.meetingSummary", { summary })
                            : copy("growth.server.signals.meeting"),
                    };
                }
                case "reply_logged": {
                    const summary = text(p.summary);
                    return {
                        when,
                        at,
                        text: `Reply received${summary ? `: ${summary}` : ""}`,
                        cites: [],
                        copy: summary
                            ? copy("growth.server.signals.replySummary", { summary })
                            : copy("growth.server.signals.reply"),
                    };
                }
                case "document_shared": {
                    const title = text(p.title);
                    return {
                        when,
                        at,
                        text: `Document shared${title ? `: ${title}` : ""}`,
                        cites: [],
                        copy: title
                            ? copy("growth.server.signals.documentTitle", { title })
                            : copy("growth.server.signals.document"),
                    };
                }
                case "agreement_signed":
                    return {
                        when,
                        at,
                        text: "Agreement recorded",
                        cites: [],
                        copy: copy("growth.server.signals.agreement"),
                    };
                default: {
                    const stage = text(p.stage);
                    return {
                        when,
                        at,
                        text: `Imported at ${stage ?? "an existing"} stage`,
                        cites: [],
                        copy: stage
                            ? copy("growth.server.signals.imported", { stage })
                            : copy("growth.server.signals.importedExisting"),
                    };
                }
            }
        });
}

export function fitBreakdownOf(rel: RelationshipRecord): FitBreakdown | null {
    const b = rel.fitBreakdown;
    if (!b) return null;
    return {
        archetype: [b.roleMatch + b.categoryOverlap, 45],
        size: [b.sizeFit, 5],
        geography: [b.territoryMatch, 20],
        signals: [b.evidenceDepth + b.freshness + b.knownSignal, 30],
        disqualifiers: b.excludedBecause ? [b.excludedBecause] : [],
    };
}

// ── People and other routes (what research found to reach a company by) ───

type ContactChannel = NonNullable<RelationshipRecord["dossier"]>["contactChannels"][number];

/** A channel's value as an email address ("info@x.com", "mailto:info@x.com"), else null. */
function emailOf(value: string): string | null {
    const v = value
        .trim()
        .replace(/^mailto:/i, "")
        .split("?")[0]!
        .trim();
    return EMAIL.test(v) ? v : null;
}

/**
 * The dossier's email addresses, each once (whatever the route was called:
 * "email", "general inbox", "chartering desk email"), with the index of the
 * channel it came from.
 */
function channelEmails(
    channels: readonly ContactChannel[]
): Array<{ email: string; index: number; channel: ContactChannel }> {
    const seen = new Set<string>();
    const out: Array<{ email: string; index: number; channel: ContactChannel }> = [];
    for (const [index, channel] of channels.entries()) {
        const email = emailOf(channel.value);
        if (!email || seen.has(email.toLowerCase())) continue;
        seen.add(email.toLowerCase());
        out.push({ email, index, channel });
    }
    return out;
}

/** The dossier's email addresses, each once: the mailboxes outreach can write to. */
export function contactEmails(dossier: RelationshipRecord["dossier"]): string[] {
    return channelEmails(dossier?.contactChannels ?? []).map(e => e.email);
}

/**
 * Everyone research found at a company: each published mailbox (a shared
 * inbox, or a person's address), then each decision maker the company's own
 * pages name, who has no email yet ("none", so outreach passes them by).
 * Row ids are stable: `<relationship>:<channel index>` for a mailbox,
 * `<relationship>:dm:<decision maker index>` for a named decision maker.
 */
export function contactPeople(
    rel: RelationshipRecord,
    org: PartnerOrgRecord,
    blockedReason: string | null,
    blockedReasonCopy: Copy | null = null
): PersonRow[] {
    const shared = {
        companyId: rel.id,
        companyName: org.name,
        seniority: "—",
        source: "Dossier",
        sourceUrl: null,
        blockedReason,
        sourceCopy: copy("growth.server.people.dossier"),
        blockedReasonCopy: blockedReason ? blockedReasonCopy : null,
    } as const;
    const mailboxes = channelEmails(rel.dossier?.contactChannels ?? []).map(
        ({ email, index, channel }) => {
            const local = email.split("@")[0]!;
            const generic = GENERIC_LOCAL.test(local);
            const inbox = local.toLowerCase();
            const name = generic ? `${inbox}@ inbox` : local.replace(/[._-]+/g, " ");
            return {
                ...shared,
                id: `${rel.id}:${index}`,
                name,
                initials: generic ? "@" : initials(name),
                title: generic ? "Shared inbox" : channel.channel,
                email,
                emailStatus: generic ? "generic" : "found",
                nameCopy: generic ? copy("growth.server.people.inbox", { local: inbox }) : null,
                titleCopy: generic ? copy("growth.server.people.sharedInbox") : null,
            } satisfies PersonRow;
        }
    );
    const seen = new Set<string>();
    const named: PersonRow[] = [];
    for (const [index, dm] of (rel.dossier?.decisionMakers ?? []).entries()) {
        const name = dm.name?.trim();
        if (!name) continue;
        const key = `${name.toLowerCase()}|${dm.title.trim().toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        named.push({
            ...shared,
            id: `${rel.id}:dm:${index}`,
            name,
            initials: initials(name),
            title: dm.title.trim(),
            email: null,
            emailStatus: "none",
            nameCopy: null,
            titleCopy: null,
        });
    }
    return [...mailboxes, ...named];
}

/**
 * A page address as research writes it: a URL, "www.…", or a bare domain
 * with a path ("acme.com/contact"). A bare "J.Smith" is not one.
 */
const PAGE = /^(https?:\/\/\S+|www\.\S+|([a-z0-9-]+\.)+[a-z]{2,}\/\S*)$/i;

/** How the company page shows a route: a number to call, a page to open, or words. */
function routeKind(channel: string, value: string): ContactRoute["kind"] {
    if (PAGE.test(value)) return "page";
    // A fax number is not a number to call.
    if (/\bfax\b/i.test(channel)) return "text";
    const digits = value.replace(/\D/g, "").length;
    if (/^\+?[\d\s().\-/]+$/.test(value) && digits >= 6 && digits <= 15) return "phone";
    if (/phone|tel|call|mobile|whatsapp/i.test(channel) && digits >= 6) return "phone";
    return "text";
}

/** A `tel:` link for a number as printed ("+31 (0)10 123 4567"), an https link for a page. */
function routeHref(kind: ContactRoute["kind"], value: string): string | null {
    if (kind === "phone") {
        const dial = value
            .replace(/\(0\)/g, "")
            .replace(/[^\d+]/g, "")
            .replace(/(?!^)\+/g, "");
        return dial.replace(/\D/g, "").length >= 6 ? `tel:${dial}` : null;
    }
    if (kind === "page") return /^https?:\/\//i.test(value) ? value : `https://${value}`;
    return null;
}

/** The site reader's own route names, worded; the research model's free text stays as it wrote it. */
const ROUTE_LABELS: ReadonlyArray<[RegExp, string, Copy]> = [
    [/^(phone|telephone|tel)$/, "Phone", copy("growth.server.contact.phone")],
    [/^contact page$/, "Contact page", copy("growth.server.contact.page")],
    // The model writes "form", "web form" or "contact form" for the same thing.
    [
        /^((contact|web|online|enquiry|inquiry) )?form$/,
        "Contact form",
        copy("growth.server.contact.form"),
    ],
];

function routeLabel(channel: string): { label: string; labelCopy: Copy | null } {
    const name = channel.trim();
    const fixed = ROUTE_LABELS.find(([shape]) => shape.test(name.toLowerCase()));
    // A route the research named itself ("chartering desk") reads as a label.
    const asLabel = name.charAt(0).toUpperCase() + name.slice(1);
    return fixed ? { label: fixed[1], labelCopy: fixed[2] } : { label: asLabel, labelCopy: null };
}

/**
 * What the company page lists under "Other ways to reach them": every route
 * that is not an email address (a phone number, a contact page or form, a
 * desk the research named), each once and cited; and "who decides", the
 * decision makers known only by title.
 */
export function otherRoutes(
    rel: RelationshipRecord,
    evidence: EvidenceRecord[]
): { routes: ContactRoute[]; whoDecides: DecisionTitle[] } {
    const { numberOf } = numberEvidence(evidence);
    const seen = new Set<string>();
    const routes: ContactRoute[] = [];
    for (const [index, channel] of (rel.dossier?.contactChannels ?? []).entries()) {
        const value = channel.value.trim();
        if (!value || emailOf(value)) continue;
        const kind = routeKind(channel.channel, value);
        const href = routeHref(kind, value);
        const shown = href && kind !== "text" ? kind : "text";
        const key = `${shown}|${(href ?? value).toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        routes.push({
            id: `${rel.id}:route:${index}`,
            kind: shown,
            ...routeLabel(channel.channel),
            value,
            href: shown === "text" ? null : href,
            cites: cites(channel.evidenceIds, numberOf),
        });
    }
    const titles = new Set<string>();
    const whoDecides: DecisionTitle[] = [];
    for (const dm of rel.dossier?.decisionMakers ?? []) {
        const title = dm.title.trim();
        if (dm.name?.trim() || !title || titles.has(title.toLowerCase())) continue;
        titles.add(title.toLowerCase());
        whoDecides.push({ title, cites: cites(dm.evidenceIds, numberOf) });
    }
    return { routes, whoDecides };
}

// ── Companies ─────────────────────────────────────────────────────────────

const FOUND_VIA: Record<RelationshipRecord["source"], Omit<FoundVia, "url" | "at">> = {
    discovery: {
        sourceId: "discovery",
        label: "Discovery run",
        kind: "api",
        labelCopy: copy("growth.server.companies.foundVia.discovery"),
    },
    import: {
        sourceId: "import",
        label: "Imported",
        kind: "api",
        labelCopy: copy("growth.server.companies.foundVia.import"),
    },
    manual: {
        sourceId: "manual",
        label: "Added by you",
        kind: "api",
        labelCopy: copy("growth.server.companies.foundVia.manual"),
    },
};

/** Why a person cannot be contacted when their company is excluded. */
export function excludedBlock(row: Pick<CompanyRow, "excluded" | "excludedReason">): {
    reason: string;
    copy: Copy;
} | null {
    if (!row.excluded) return null;
    return row.excludedReason === null
        ? { reason: "Company excluded: by you", copy: copy("growth.server.companies.blockedByYou") }
        : {
              reason: `Company excluded: ${row.excludedReason}`,
              copy: copy("growth.server.companies.blockedExcludedFromRuns"),
          };
}

export interface RowContext {
    latestRunId: string | null;
    excludedDomains: ReadonlySet<string>;
    now?: Date;
}

/**
 * The company in a line: its profile's first sentence, else what the company
 * index said about it. Both are cleaned of the index's markdown ("# DESMI
 * DESMI is a …"), which descriptions stored before the engine cleaned them
 * still carry.
 */
/**
 * Abbreviations that end in a full stop without ending the sentence: company
 * forms ("Mitsui-Soko (Singapore) Pte. Ltd. is …") and a few others.
 */
const NOT_A_SENTENCE_END =
    /(?:^|[\s(])(?:pte|ltd|co|inc|corp|llc|plc|bv|nv|gmbh|ag|sa|srl|spa|ab|as|oy|kk|bhd|sdn|pty|no|st|dr|mr|ms|vs|etc|e\.g|i\.e|u\.s|u\.k)\.$/i;

/** The first sentence of a text, not stopping at "Pte." or "Co.". */
export function firstSentence(text: string): string {
    const ends = /[.!?](?=\s|$)/g;
    for (let m = ends.exec(text); m; m = ends.exec(text)) {
        const upTo = text.slice(0, m.index + 1);
        if (!NOT_A_SENTENCE_END.test(upTo)) return upTo.trim();
    }
    return text.trim();
}

export function whyOf(item: PartnerListItem): string {
    return ownWhy(item) ?? "Not profiled yet";
}

function ownWhy(item: PartnerListItem): string | null {
    const raw = item.relationship.dossier?.summary;
    const summary = raw ? cleanCompanyText(raw, item.org.name) : "";
    if (summary) return firstSentence(summary);
    const description = item.org.description
        ? cleanCompanyText(item.org.description, item.org.name)
        : "";
    return description || (item.relationship.fitRationale ?? null);
}

/** Set only when `whyOf` had nothing of the company's own to say. */
function whyCopyOf(item: PartnerListItem): Copy | null {
    return ownWhy(item) === null ? copy("growth.server.companies.notProfiled") : null;
}

export function toCompanyRow(item: PartnerListItem, ctx: RowContext): CompanyRow {
    const { relationship: rel, org } = item;
    const excluded = isExcluded(org, rel, ctx.excludedDomains);
    const people = contactPeople(rel, org, null).length;
    return {
        id: rel.id,
        name: org.name,
        domain: org.domain,
        hq:
            [org.city ?? org.region, org.country].filter(Boolean).join(", ") ||
            (org.country ?? "—"),
        country: org.country ?? rel.territory?.country ?? "—",
        sizeBand: org.sizeBand,
        archetype: rel.dossier?.roles.join(", ") ?? rel.kind,
        why: whyOf(item),
        imageUrl: org.imageUrl ?? null,
        iconUrl: org.iconUrl ?? null,
        fit: rel.fitScore,
        fitThreshold: FIT_THRESHOLD,
        ruledOut: rel.fitBreakdown?.excludedBecause ?? null,
        stage: rel.stage,
        staleDays: staleDays(item, ctx.now),
        people,
        lastActivityAt: iso(rel.lastActivityAt),
        foundVia: [
            {
                ...FOUND_VIA[rel.source],
                url: org.domain ? `https://${org.domain}` : null,
                at: rel.createdAt.toISOString(),
            },
        ],
        isNew: ctx.latestRunId !== null && org.firstSeenRunId === ctx.latestRunId,
        excluded,
        excludedReason: excluded ? "Excluded from runs" : null,
        whyCopy: whyCopyOf(item),
        excludedReasonCopy: excluded ? copy("growth.server.companies.excludedFromRuns") : null,
    };
}

export function toCompanyDetail(
    item: PartnerListItem,
    evidence: EvidenceRecord[],
    events: RelationshipEventRecord[],
    hasAgreement: boolean,
    viewerId: string,
    ctx: RowContext
): CompanyDetail {
    const row = toCompanyRow(item, ctx);
    const claims = profileClaims(item.relationship, evidence, item.org.name);
    const reach = otherRoutes(item.relationship, evidence);
    const blocked = excludedBlock(row);
    return {
        ...row,
        about: claims.about,
        whyFit: claims.whyFit,
        openQuestions: claims.openQuestions,
        signals: signalsFromEvents(events),
        evidence: claims.evidence,
        otherRoutes: reach.routes,
        whoDecides: reach.whoDecides,
        people: contactPeople(
            item.relationship,
            item.org,
            blocked?.reason ?? null,
            blocked?.copy ?? null
        ),
        deal: toDeal(item, hasAgreement, viewerId, ctx.now),
        fitBreakdown: fitBreakdownOf(item.relationship),
        profileDocumentTitle: item.relationship.dossierDocumentId
            ? `${item.org.name} — dossier`
            : null,
        profiledAt: iso(item.org.lastEnrichedAt),
    };
}

export function toDeal(
    item: PartnerListItem,
    hasAgreement: boolean,
    viewerId: string,
    now?: Date
): DealDto {
    const rel = item.relationship;
    const owner = ownerName(rel, viewerId);
    return {
        id: rel.id,
        companyId: rel.id,
        stage: rel.stage,
        ownerName: owner,
        ownerIsViewer: rel.ownerUserId !== null && rel.ownerUserId === viewerId,
        ownerInitials: owner ? (owner === "You" ? "ME" : initials(owner)) : null,
        nextStep: rel.nextAction,
        nextStepAt: iso(rel.nextActionAt),
        stageChangedAt: rel.stageChangedAt.toISOString(),
        lastActivityAt: iso(rel.lastActivityAt),
        staleDays: staleDays(item, now),
        allowedMoves: allowedMoves(rel, hasAgreement),
    };
}

export function viewMatches(row: CompanyRow, view: CompaniesView): boolean {
    switch (view) {
        case "all":
            return !row.excluded;
        case "new":
            return !row.excluded && row.isNew;
        case "highfit":
            return !row.excluded && (row.fit ?? 0) >= FIT_THRESHOLD;
        case "uncontacted":
            return !row.excluded && (row.stage === "lead" || row.stage === "qualified");
        case "excluded":
            return row.excluded;
    }
}

export function sortRows(rows: CompanyRow[], sort: CompaniesSort): CompanyRow[] {
    const activity = (r: CompanyRow) =>
        r.lastActivityAt ? new Date(r.lastActivityAt).getTime() : 0;
    return [...rows].sort((a, b) =>
        sort === "name"
            ? a.name.localeCompare(b.name)
            : sort === "activity"
              ? activity(b) - activity(a)
              : (b.fit ?? -1) - (a.fit ?? -1) || a.name.localeCompare(b.name)
    );
}

export function searchMatches(row: CompanyRow, q: string): boolean {
    const needle = q.trim().toLowerCase();
    if (!needle) return true;
    return [row.name, row.domain ?? "", row.hq, row.why, row.archetype].some(t =>
        t.toLowerCase().includes(needle)
    );
}

// ── Segments (programs) ───────────────────────────────────────────────────

const KIND_WORD: Record<string, string> = {
    importer: "Importers",
    distributor: "Distributors",
    wholesaler: "Wholesalers",
    retailer: "Retailers",
    agent: "Agents",
    reseller: "Resellers",
    supplier: "Suppliers",
    customer: "Customers",
};

/** A kind's plural word, or free text (a buyer type the member named) as it is. */
const kindWord = (kind: string) => (Object.hasOwn(KIND_WORD, kind) ? KIND_WORD[kind]! : kind);

/** Buyer types a customer segment's headline names, from the member's own list. */
const BUYER_TYPES_SHOWN = 2;

/**
 * Who a segment's headline and subtitle say it looks for. A customer segment
 * names its buyer types ("Shipping lines, Ports") rather than "Customers";
 * the word stands only when the member named none.
 */
function headlineKinds(program: Pick<ProgramRecord, "partnerKinds" | "categories">): string[] {
    const named = program.categories.slice(0, BUYER_TYPES_SHOWN);
    return segmentKinds(program).flatMap(k =>
        k === CUSTOMER_KIND && named.length > 0 ? named : [k]
    );
}

/** Where as one word when a segment has no territory. */
const WORLDWIDE = "Worldwide";

export function segmentCounts(rows: CompanyRow[], sourcesOn: number): SegmentSummary["counts"] {
    const live = rows.filter(r => !r.excluded);
    return {
        companies: live.length,
        people: live.reduce((n, r) => n + r.people, 0),
        deals: live.filter(r => r.stage !== "lead").length,
        sources: sourcesOn,
    };
}

/**
 * A partner kind as the plural buyer type ("Distributors"), as a copy. Free
 * text (a buyer type the member named) is worded as it is.
 */
export function kindCopy(kind: string): Copy {
    return copy("growth.server.segment.kind", { kind });
}

export function toSegmentSummary(
    program: ProgramRecord,
    rows: CompanyRow[],
    sourcesOn: number
): SegmentSummary {
    const countries = program.targetTerritories.map(t => t.country);
    const worldwide = isWorldwide(program.targetTerritories);
    const kinds = headlineKinds(program);
    const kindsText = kinds.map(kindWord).join(", ");
    return {
        id: program.id,
        name: program.name,
        subtitle: `${worldwide ? WORLDWIDE : countries.join(", ")} · ${kindsText}`,
        headline: worldwide
            ? `${kindsText} worldwide`
            : `${kindsText} in ${joinNatural(countries)}`,
        status: program.status === "active" ? "confirmed" : "draft",
        counts: segmentCounts(rows, sourcesOn),
        words: { kinds: kinds.map(kindCopy), countries, ...(worldwide ? { worldwide } : {}) },
    };
}

const fieldLabel = (key: string) => copy(`growth.server.segment.fields.${key}` as Copy["key"]);
const fieldSource = (key: string) =>
    copy(`growth.server.segment.fieldSources.${key}` as Copy["key"]);

export function segmentFields(program: ProgramRecord): SegmentField[] {
    const excludedDomains = program.knownPartnerDomains.length;
    const kinds = segmentKinds(program);
    const worldwide = isWorldwide(program.targetTerritories);
    return [
        {
            key: "offering",
            label: "What you sell",
            value: program.offering,
            sources: ["from the program"],
            editable: true,
            labelCopy: fieldLabel("offering"),
            sourcesCopy: [fieldSource("program")],
        },
        {
            key: "archetype",
            label: "Buyer type",
            value: kinds.map(kindWord),
            sources: ["from the program · partner kinds"],
            editable: false,
            labelCopy: fieldLabel("archetype"),
            sourcesCopy: [fieldSource("partnerKinds")],
            valueCopy: kinds.map(kindCopy),
        },
        {
            key: "industries",
            label: "Industries",
            value: program.categories,
            sources: ["from the program · categories"],
            editable: true,
            labelCopy: fieldLabel("industries"),
            sourcesCopy: [fieldSource("categories")],
        },
        {
            key: "geographies",
            label: "Where",
            // "Worldwide" reads back as worldwide when the field is saved as it is.
            value: worldwide
                ? [WORLDWIDE]
                : program.targetTerritories.map(t =>
                      t.region ? `${t.country}:${t.region}` : t.country
                  ),
            sources: ["from the program · territories"],
            editable: true,
            labelCopy: fieldLabel("geographies"),
            sourcesCopy: [fieldSource("territories")],
            ...(worldwide ? { valueCopy: [copy("growth.server.segment.worldwide")] } : {}),
        },
        {
            // The key the Segment screen (and the dev harness) shows as domains.
            key: "seedDomains",
            label: "Customers like these",
            value: program.customerDomains,
            sources: program.customerDomains.length > 0 ? ["from the program · customers"] : [],
            editable: true,
            labelCopy: fieldLabel("seedDomains"),
            sourcesCopy: program.customerDomains.length > 0 ? [fieldSource("customers")] : [],
        },
        {
            key: "disqualifiers",
            label: "Not a fit",
            value: program.constraints ?? "",
            sources: program.constraints ? ["from the program · constraints"] : [],
            editable: true,
            labelCopy: fieldLabel("disqualifiers"),
            sourcesCopy: program.constraints ? [fieldSource("constraints")] : [],
        },
        {
            key: "exclusions",
            label: "Already partners",
            value:
                excludedDomains > 0 ? `${excludedDomains} domains excluded from every run` : "None",
            sources: ["from the program and imports"],
            editable: false,
            labelCopy: fieldLabel("exclusions"),
            sourcesCopy: [fieldSource("imports")],
            valueCopy:
                excludedDomains > 0
                    ? copy("growth.server.segment.exclusionsCount", {
                          count: String(excludedDomains),
                      })
                    : copy("growth.server.segment.exclusionsNone"),
        },
    ];
}

export function toSegment(
    program: ProgramRecord,
    rows: CompanyRow[],
    sourcesOn: number
): SegmentDto {
    return {
        ...toSegmentSummary(program, rows, sourcesOn),
        derivedAt: program.createdAt.toISOString(),
        confirmedAt: program.status === "active" ? program.createdAt.toISOString() : null,
        basis: { documents: 0, hasProfile: true },
        fields: segmentFields(program),
    };
}

/** Labels of letters, digits and inner hyphens; a top-level domain of two or more letters. */
const DOMAIN_SHAPE =
    /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;

/** A company website as typed ("https://www.Acme.com/about", "acme.com") to its domain. */
export function customerDomainOf(input: string): string | null {
    const domain = normalizeDomain(input);
    return domain && DOMAIN_SHAPE.test(domain) ? domain : null;
}

/**
 * The "Customers like these" list as entered: each entry (or several in one,
 * split on commas and spaces) to a bare domain, each once, in order. What is
 * not a website comes back in `invalid` as typed; more than the cap is
 * `tooMany`.
 */
export function parseCustomerDomains(values: readonly string[]): {
    domains: string[];
    invalid: string[];
    tooMany: boolean;
} {
    const domains: string[] = [];
    const invalid: string[] = [];
    for (const entry of values.flatMap(v => v.split(/[\s,，、;]+/)).filter(Boolean)) {
        const domain = customerDomainOf(entry);
        if (!domain) invalid.push(entry);
        else if (!domains.includes(domain)) domains.push(domain);
    }
    return { domains, invalid, tooMany: domains.length > MAX_CUSTOMER_DOMAINS };
}

export function joinNatural(items: string[]): string {
    if (items.length <= 1) return items.join("");
    return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

// ── Sources (what the gather stage really has) ────────────────────────────

export interface SourceAvailability {
    /**
     * Company discovery through the server's search engine (SEARCH_PROVIDER):
     * its company index where it has one (Exa), else ordinary web search.
     */
    web: boolean;
    /** Lookalikes of the segment's customers: needs an engine with a company index (Exa). */
    lookalike: boolean;
    /** The search engine's name ("Exa", "SearXNG"); null when web search is off. */
    engine: string | null;
    /** The setting that turns web search on: the chosen engine's missing key, or SEARCH_PROVIDER. */
    webRequires: string;
    /** The setting that brings lookalikes: EXA_API_KEY, or SEARCH_PROVIDER=exa while another engine is named. */
    lookalikeRequires: string;
    place: boolean;
    trade: boolean;
    screening: boolean;
}

/**
 * The search half of `SourceAvailability`, from the server's search setup
 * (`describeSearchSetup`). Each row names the one setting that would turn it
 * on: a named engine missing its key needs that key, not SEARCH_PROVIDER; a
 * name that isn't an engine needs a valid one; and while SEARCH_PROVIDER names
 * another engine, an Exa key alone never brings lookalikes back.
 */
export function searchSourceAvailability(
    setup: SearchSetupView
): Pick<SourceAvailability, "web" | "lookalike" | "engine" | "webRequires" | "lookalikeRequires"> {
    const web = setup.provider !== null;
    const exaKey = setup.providers.some(p => p.id === "exa" && p.configured);
    const otherEngineNamed = setup.source === "setting" && setup.requested !== "exa";
    return {
        web,
        lookalike: setup.capabilities.companies,
        engine: web ? setup.label : null,
        webRequires:
            setup.problem === "missing-credentials" && setup.credential
                ? setup.credential
                : setup.problem === "unknown-provider"
                  ? `SEARCH_PROVIDER=${setup.providers.map(p => p.id).join("|")}`
                  : "SEARCH_PROVIDER",
        // Unset, Exa comes first, so its key is enough.
        lookalikeRequires: !otherEngineNamed
            ? "EXA_API_KEY"
            : exaKey
              ? "SEARCH_PROVIDER=exa"
              : "SEARCH_PROVIDER=exa + EXA_API_KEY",
    };
}

const SOURCE_LABEL: Record<SourceCount["source"], string> = {
    web: "Web search",
    lookalike: "Lookalikes",
    place: "Places",
    trade: "Trade data",
};
const KEYLESS_LABEL: Record<SourceCount["source"], string> = {
    web: "Web search",
    lookalike: "Lookalikes",
    place: "OpenStreetMap",
    trade: "Trade data",
};
const FIXTURE_LABEL: Record<SourceCount["source"], string> = {
    web: "Sample web search",
    lookalike: "Lookalikes",
    place: "Sample places",
    trade: "Sample trade data",
};

export function sourceLabel(
    source: SourceCount["source"],
    mode: RunRecord["options"]["mode"]
): string {
    return mode === "keyless"
        ? KEYLESS_LABEL[source]
        : mode === "fixture"
          ? FIXTURE_LABEL[source]
          : SOURCE_LABEL[source];
}

export function sourceLabelCopy(
    source: SourceCount["source"],
    mode: RunRecord["options"]["mode"]
): Copy {
    const set = mode === "keyless" ? "keyless" : mode === "fixture" ? "fixture" : "live";
    return copy(`growth.server.sources.labels.${set}.${source}` as Copy["key"]);
}

/**
 * The gather stage's fixed source details (`gather` in the pipeline) in
 * words. A provider's own error message has none and stays as it came.
 */
const SOURCE_DETAIL: Record<string, Copy> = {
    "no web queries planned": copy("growth.server.sources.details.noWebQueries"),
    "web search not configured": copy("growth.server.sources.details.webNotConfigured"),
    "zero results": copy("growth.server.sources.details.zeroResults"),
    "no place queries planned": copy("growth.server.sources.details.noPlaceQueries"),
    "place search not configured": copy("growth.server.sources.details.placeNotConfigured"),
    "trade data not configured": copy("growth.server.sources.details.tradeNotConfigured"),
    "needs Exa as the search engine": copy("growth.server.sources.details.lookalikeNeedsExa"),
    // Runs recorded before the search engine became a setting.
    "needs EXA_API_KEY": copy("growth.server.sources.details.lookalikeNeedsExa"),
    "no customers yet": copy("growth.server.sources.details.noCustomersYet"),
    // The free place search keeps what it has asked: its pool is not complete yet.
    "more places on the next run": copy("growth.server.sources.details.morePlacesNextRun"),
    // …or it is not complete and no free server is left to ask.
    "not every place could be listed": copy("growth.server.sources.details.notEveryPlace"),
};

export function sourceDetailCopy(detail: string | null | undefined): Copy | null {
    if (!detail) return null;
    const fixed = SOURCE_DETAIL[detail];
    if (fixed) return fixed;
    const from = /^from (\d+) customers?$/.exec(detail);
    if (from)
        return copy("growth.server.sources.details.fromCustomers", { count: Number(from[1]) });
    const seedsFailed = /^(\d+) of (\d+) customers failed$/.exec(detail);
    if (seedsFailed)
        return copy("growth.server.sources.details.customersFailed", {
            failed: seedsFailed[1]!,
            total: seedsFailed[2]!,
        });
    const failed = /^(\d+) (queries|territories) failed$/.exec(detail);
    if (failed)
        return copy(
            failed[2] === "queries"
                ? "growth.server.sources.details.queriesFailed"
                : "growth.server.sources.details.territoriesFailed",
            { count: failed[1]! }
        );
    return null;
}

const rowCopy = (id: string, field: "label" | "description", values?: Record<string, string>) =>
    copy(`growth.server.sources.rows.${id}.${field}` as Copy["key"], values);
const costCopy = (cost: "free" | "creditsPerRun" | "included" | "providerRates") =>
    copy(`growth.server.sources.costs.${cost}`);

export function sourceRows(avail: SourceAvailability, latest: RunRecord | null): SourceRow[] {
    const mode = latest?.options.mode ?? null;
    // Which web row: the engine's company index, its plain web search, or off.
    const webCopyId = !avail.web ? "webOff" : avail.lookalike ? "web" : "webSearch";
    const engine = avail.engine ?? "";
    const yieldFor = (id: SourceCount["source"], forMode: RunRecord["options"]["mode"]) => {
        const s = latest?.summary?.sources.find(x => x.source === id);
        if (!latest || mode !== forMode || !s || s.status === "skipped") return null;
        return {
            found: s.results,
            newCompanies: 0,
            cost: "included",
            at: (latest.startedAt ?? latest.createdAt).toISOString(),
            costCopy: costCopy("included"),
        };
    };
    const rows: SourceRow[] = [
        {
            id: "osm",
            label: "OpenStreetMap",
            kind: "api",
            description:
                "Real places with a website — shops, cafés, workshops, offices — in each city or country, of the kinds closest in meaning to who you sell to. Free, no key; used whenever no search provider is configured.",
            enabled: true,
            available: true,
            requires: null,
            cost: "free",
            locked: true,
            lastYield: yieldFor("place", "keyless"),
        },
        {
            id: "web",
            label: !avail.web
                ? "Web search"
                : avail.lookalike
                  ? `Company search (${engine})`
                  : `Web search (${engine})`,
            kind: "api",
            description: !avail.web
                ? "Companies found through the server's web search engine. Needs a model for the research agent."
                : avail.lookalike
                  ? `${engine}'s company index: the homepages of companies matching each query in each territory. Needs a model for the research agent.`
                  : `${engine} web search: the site of each result stands for a company. A company index and lookalikes need Exa as the search engine. Needs a model for the research agent.`,
            enabled: avail.web,
            available: avail.web,
            requires: avail.webRequires,
            cost: "credits per run",
            locked: true,
            lastYield: yieldFor("web", "live"),
        },
        {
            id: "lookalike",
            label: "Lookalikes",
            kind: "api",
            description:
                "Companies like your customers: the ones you list on the segment and your won deals, up to five per run, from the search engine's company index (Exa). Customers are never prospected themselves.",
            enabled: avail.lookalike,
            available: avail.lookalike,
            requires: avail.lookalikeRequires,
            cost: "credits per run",
            locked: true,
            lastYield: yieldFor("lookalike", "live"),
        },
        {
            id: "place",
            label: "Places",
            kind: "api",
            description: "Foursquare place search around each city territory.",
            enabled: avail.place,
            available: avail.place,
            requires: "FOURSQUARE_SERVICE_KEY",
            cost: "included",
            locked: true,
            lastYield: yieldFor("place", "live"),
        },
        {
            id: "trade",
            label: "Trade data",
            kind: "api",
            description: "Import shipment records by HS code, when a provider is configured.",
            enabled: avail.trade,
            available: avail.trade,
            requires: "TRADE_DATA_PROVIDER",
            cost: "provider rates",
            locked: true,
            lastYield: yieldFor("trade", "live"),
        },
        {
            id: "screening",
            label: "Sanctions screening",
            kind: "signal",
            description: "OpenSanctions match on every shortlisted organisation. Advisory only.",
            enabled: avail.screening,
            available: avail.screening,
            requires: "OPENSANCTIONS_API_URL",
            cost: "free",
            locked: true,
            lastYield: null,
        },
        {
            id: "sample",
            label: "Sample data",
            kind: "api",
            description:
                "Deterministic stand-ins for every provider. No keys, no credits. Use the switch on Runs.",
            enabled: true,
            available: true,
            requires: null,
            cost: "free",
            locked: true,
            lastYield: null,
        },
    ];
    const COST: Record<string, "free" | "creditsPerRun" | "included" | "providerRates"> = {
        free: "free",
        "credits per run": "creditsPerRun",
        included: "included",
        "provider rates": "providerRates",
    };
    return rows.map(row => {
        const copyId = row.id === "web" ? webCopyId : row.id;
        const values = row.id === "web" && avail.web ? { engine } : undefined;
        return {
            ...row,
            labelCopy: rowCopy(copyId, "label", values),
            descriptionCopy: rowCopy(copyId, "description", values),
            costCopy: costCopy(COST[row.cost]!),
        };
    });
}

export function toYield(s: SourceCount, mode: RunRecord["options"]["mode"] = "live"): SourceYield {
    return {
        sourceId: `${mode}:${s.source}`,
        label: sourceLabel(s.source, mode),
        kind: "api",
        found: s.results,
        newCompanies: null,
        inDeals: null,
        status: s.status,
        detail: s.detail ?? null,
        labelCopy: sourceLabelCopy(s.source, mode),
        detailCopy: sourceDetailCopy(s.detail),
    };
}

// ── Runs ──────────────────────────────────────────────────────────────────

const rank = (status: string) => RUN_STATUSES.indexOf(status as (typeof RUN_STATUSES)[number]);

function statusOf(run: RunRecord, startsAt: string, endsBefore: string): StepStatus {
    if (run.status === "failed") return "failed";
    const r = rank(run.status);
    if (run.status === "completed" || r >= rank(endsBefore)) return "done";
    if (r >= rank(startsAt)) return "running";
    return "waiting";
}

/** Where a running run's profiling has got to: shortlist members enriched since it started. */
export interface RunProgress {
    profiled: number;
    shortlisted: number;
}

/**
 * `people`: people at the companies the run shortlisted (mailboxes and named
 * decision makers), which the caller counts from the segment's companies.
 */
export function toRunDto(run: RunRecord, progress: RunProgress | null = null, people = 0): RunDto {
    const summary = run.summary;
    const sourceChildren: RunStep[] = (
        summary?.sources ??
        SOURCE_IDS.map(source => ({
            source,
            queries: 0,
            results: 0,
            status: "skipped" as const,
            detail: undefined,
        }))
    ).map(s => ({
        id: s.source,
        label: sourceLabel(s.source, run.options.mode),
        detail: s.detail ?? (s.status === "skipped" && !summary ? null : null),
        status: !summary
            ? statusOf(run, "gathering", "resolving")
            : s.status === "skipped"
              ? "skipped"
              : s.status === "failed"
                ? "failed"
                : "done",
        right: summary && s.status !== "skipped" ? `${s.results} found` : null,
        labelCopy: sourceLabelCopy(s.source, run.options.mode),
        detailCopy: sourceDetailCopy(s.detail),
        rightCopy:
            summary && s.status !== "skipped"
                ? copy("growth.server.runs.found", { count: String(s.results) })
                : null,
    }));
    const n = (value: number) => String(value);
    const stepLabel = (id: string) => copy(`growth.server.runs.steps.${id}` as Copy["key"]);
    const sourcesOk = summary?.sources.filter(s => s.status === "ok").length ?? 0;
    const sourcesRun = summary?.sources.filter(s => s.status !== "skipped").length ?? 0;
    const profileTotal = run.candidateOrgIds?.length ?? run.options.maxCandidates;
    // What filling the shortlist cost: the companies the fit check read, the
    // companies it did not have to read because an earlier run's verdict still
    // answered for them ("known"), and the verdicts the ranking already knew
    // when it started. "Known" is said only when there were any, so a first
    // run reads as it always did. A check that broke off says so instead of
    // showing a tick. Every text stays short: the run sheet is 460px wide and
    // a row is one line. With "known" in it the row has no room left for the
    // note on the right (measured in the sheet: "5 read, 12 known, 1 turned
    // away" is cut off beside "18 earlier verdicts"), so that note is left out
    // then: "known" already says earlier verdicts were used.
    const fitCheckStep = (fit: NonNullable<RunSummary["fitCheck"]>): RunStep => {
        const stopped = fit.incomplete === true;
        const known = fit.known ?? 0;
        const startedFrom = known > 0 ? 0 : fit.startedFrom;
        return {
            id: "fit-check",
            label: "Fit check",
            detail: !stopped
                ? known > 0
                    ? `${fit.checked} read, ${known} known, ${fit.rejected} turned away`
                    : `${fit.checked} read, ${fit.rejected} turned away`
                : known > 0
                  ? `stopped after ${fit.checked} read, ${known} known`
                  : fit.checked > 0
                    ? `stopped after ${fit.checked} read`
                    : "could not run",
            status: stopped ? "failed" : "done",
            right:
                startedFrom > 0
                    ? `${startedFrom} earlier verdict${startedFrom === 1 ? "" : "s"}`
                    : null,
            labelCopy: stepLabel("fitCheck"),
            detailCopy: !stopped
                ? known > 0
                    ? copy("growth.server.runs.fitReadKnown", {
                          checked: n(fit.checked),
                          known: n(known),
                          rejected: n(fit.rejected),
                      })
                    : copy("growth.server.runs.fitRead", {
                          checked: n(fit.checked),
                          rejected: n(fit.rejected),
                      })
                : known > 0
                  ? copy("growth.server.runs.fitStoppedKnown", {
                        checked: n(fit.checked),
                        known: n(known),
                    })
                  : fit.checked > 0
                    ? copy("growth.server.runs.fitStopped", { checked: n(fit.checked) })
                    : copy("growth.server.runs.fitNotRun"),
            rightCopy:
                startedFrom > 0
                    ? copy("growth.server.runs.fitStartedFrom", { count: startedFrom })
                    : null,
        };
    };
    const steps: RunStep[] = [
        {
            id: "segment",
            label: "Segment confirmed",
            detail: null,
            status: "done",
            right: null,
            labelCopy: stepLabel("segment"),
        },
        {
            id: "sources",
            label: "Sources",
            detail: summary ? `${sourcesOk} of ${sourcesRun} done` : null,
            status: statusOf(run, "profiling", "resolving"),
            right: null,
            children: sourceChildren,
            labelCopy: stepLabel("sources"),
            detailCopy: summary
                ? copy("growth.server.runs.sourcesDone", { ok: n(sourcesOk), total: n(sourcesRun) })
                : null,
        },
        {
            id: "shortlist",
            label: "Shortlist",
            detail: summary
                ? `${summary.shortlisted} of ${summary.resolved} companies`
                : run.candidateOrgIds
                  ? `${run.candidateOrgIds.length} companies`
                  : null,
            status: statusOf(run, "resolving", "enriching"),
            right: summary?.excluded ? `${summary.excluded} excluded` : null,
            labelCopy: stepLabel("shortlist"),
            detailCopy: summary
                ? copy("growth.server.runs.shortlistOf", {
                      shortlisted: n(summary.shortlisted),
                      resolved: n(summary.resolved),
                  })
                : run.candidateOrgIds
                  ? copy("growth.server.runs.companies", { count: n(run.candidateOrgIds.length) })
                  : null,
            rightCopy: summary?.excluded
                ? copy("growth.server.runs.excluded", { count: n(summary.excluded) })
                : null,
            ...(summary?.fitCheck ? { children: [fitCheckStep(summary.fitCheck)] } : {}),
        },
        {
            id: "profiles",
            label: "Profiles",
            detail: summary
                ? `${summary.enriched} of ${summary.shortlisted}`
                : progress
                  ? `${progress.profiled} of ${progress.shortlisted}`
                  : `0 of ${profileTotal}`,
            status: statusOf(run, "enriching", "completed"),
            right: summary?.gateRejections ? `${summary.gateRejections} failed grounding` : null,
            labelCopy: stepLabel("profiles"),
            detailCopy: copy(
                "growth.server.runs.profilesOf",
                summary
                    ? { done: n(summary.enriched), total: n(summary.shortlisted) }
                    : progress
                      ? { done: n(progress.profiled), total: n(progress.shortlisted) }
                      : { done: "0", total: n(profileTotal) }
            ),
            rightCopy: summary?.gateRejections
                ? copy("growth.server.runs.failedGrounding", { count: n(summary.gateRejections) })
                : null,
        },
        // People are what research found on each shortlisted company's own
        // pages (mailboxes and named decision makers); a separate people
        // lookup is still to come.
        people > 0
            ? {
                  id: "people",
                  label: "People",
                  detail: `${people} from the companies' own pages`,
                  status: "done",
                  right: null,
                  labelCopy: stepLabel("people"),
                  detailCopy: copy("growth.server.runs.peopleFound", { count: n(people) }),
              }
            : {
                  id: "people",
                  label: "People",
                  detail: "arrives with people lookup",
                  status: "skipped",
                  right: null,
                  labelCopy: stepLabel("people"),
                  detailCopy: copy("growth.server.runs.peopleLater"),
              },
    ];
    const startedAt = run.startedAt ?? run.createdAt;
    const durationMs =
        summary?.wallMs ??
        (run.completedAt
            ? run.completedAt.getTime() - startedAt.getTime()
            : Date.now() - startedAt.getTime());
    return {
        id: run.id,
        segmentId: run.programId,
        status:
            run.status === "completed"
                ? "completed"
                : run.status === "failed"
                  ? "failed"
                  : run.status === "queued"
                    ? "queued"
                    : "running",
        startedAt: startedAt.toISOString(),
        completedAt: iso(run.completedAt),
        steps,
        spend: { usd: 0, usdCap: 0, credits: run.creditsUsed },
        caps: `${run.options.maxCandidates} candidates${run.options.mode === "fixture" ? " · sample data" : run.options.mode === "keyless" ? " · public sources, no keys" : ""}`,
        capsCopy: copy(
            run.options.mode === "fixture"
                ? "growth.server.runs.capsSample"
                : run.options.mode === "keyless"
                  ? "growth.server.runs.capsKeyless"
                  : "growth.server.runs.caps",
            { count: String(run.options.maxCandidates) }
        ),
        summary: summary
            ? {
                  found: summary.mentions,
                  newCompanies: summary.resolved,
                  profiled: summary.enriched,
                  people,
                  durationMs,
                  sources: summary.sources.map(s => toYield(s, run.options.mode)),
              }
            : null,
        errorMessage: run.errorMessage,
    };
}

export function latestCompleted(runs: RunRecord[]): RunRecord | null {
    return (
        [...runs]
            .filter(r => r.status === "completed")
            .sort((a, b) => (b.completedAt?.getTime() ?? 0) - (a.completedAt?.getTime() ?? 0))[0] ??
        null
    );
}

export function inMotion(stage: SalesStage): boolean {
    return IN_MOTION.has(stage);
}
