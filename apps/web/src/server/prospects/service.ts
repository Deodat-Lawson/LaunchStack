/**
 * Prospects service: loads Distribution records for a workspace and hands
 * them to the adapter. Routes stay thin; everything that touches the
 * database lives here. Tenancy is by the `companyId` on the context, never a
 * value from the request body.
 */
import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import { prepareEmailCampaign, type Recipient } from "@launchstack/pipelines/email";
import {
    addEvent,
    createProgram,
    getDashboard,
    getOrg,
    getProgram,
    getRelationship,
    isStale,
    listAgreements,
    listEvents,
    listEvidenceForOrg,
    listExclusions,
    listPartners,
    listPrograms,
    listRuns,
    transitionStage,
    updateProgram,
    updateRelationship,
    type PartnerListItem,
} from "@launchstack/pipelines/distribution/db";
import {
    ALLOWED_TRANSITIONS,
    StageTransitionError,
} from "@launchstack/pipelines/distribution/stages";
import {
    CUSTOMER_KIND,
    MAX_CUSTOMER_DOMAINS,
    looksForCustomers,
} from "@launchstack/pipelines/distribution/types";
import { distributionPrograms } from "@launchstack/pipelines/schema";
import type {
    ProgramInput,
    ProgramPatch,
    ProgramRecord,
    RelationshipRecord,
    RunRecord,
    Territory,
} from "@launchstack/pipelines/distribution/types";
import { geocodePlace, lookUpPlace } from "@launchstack/pipelines/distribution/geocode";
import { parsePlace, parsePlaces, placeLabel } from "@launchstack/pipelines/distribution/locate";
import { getCompanyIdentity, readFact } from "@launchstack/tools/company-context";
import { resolveComplianceProvider } from "@launchstack/tools/compliance-screen";
import { isPlaceSearchConfigured } from "@launchstack/tools/place-search";
import { isTradeDataConfigured } from "@launchstack/tools/trade-data";
import { describeSearchSetup } from "@launchstack/tools/web-research";

import type {
    CheckedPlace,
    CompaniesSort,
    CompaniesView,
    CompanyDetail,
    CompanyRow,
    DealDto,
    DealRow,
    EmailStatusKind,
    HomeDto,
    NewSegmentInput,
    OutreachResult,
    PersonRow,
    RunDto,
    SalesStage,
    SegmentBatchInput,
    SegmentDto,
    SegmentSuggestion,
    SegmentSummary,
    SourceRow,
    TodoItem,
} from "~/app/employer/tools/growth/prospects/api";
import { db } from "~/server/db";
import { companyMetadata } from "~/server/db/schema";
import { copy, isCopy, type Copy } from "~/i18n/copy";
import { englishCopy } from "~/i18n/translate";
import { segmentLimitProblems } from "~/lib/prospects/segment-limits";
import { wantsWorldwide } from "~/lib/prospects/worldwide";
import { segmentKinds } from "~/server/prospects/segment-kinds";

import {
    FIT_THRESHOLD,
    contactEmails,
    contactPeople,
    excludedBlock,
    inMotion,
    latestCompleted,
    parseCustomerDomains,
    searchMatches,
    searchSourceAvailability,
    sortRows,
    sourceRows,
    toCompanyDetail,
    toCompanyRow,
    toDeal,
    toRunDto,
    type RunProgress,
    toSegment,
    toSegmentSummary,
    toYield,
    viewMatches,
    type RowContext,
    type SourceAvailability,
} from "./adapter";

export interface ProspectsCtx {
    companyId: bigint;
    /** Better Auth user id; owners are stored as this string. */
    userId: string;
    userPk: unknown;
}

/**
 * An expected failure with the status the route answers with. The sentence
 * is a `Copy` where a screen shows it: `message` is its English, and the
 * route words `copy` (and any `Copy` in `extra`) in the reader's language.
 */
export class ProspectsError extends Error {
    readonly copy: Copy | null;
    constructor(
        message: string | Copy,
        readonly status: number,
        readonly extra: Record<string, unknown> = {}
    ) {
        super(isCopy(message) ? englishCopy(message) : message);
        this.name = "ProspectsError";
        this.copy = isCopy(message) ? message : null;
    }
}

const segmentNotFound = () => new ProspectsError(copy("growth.server.errors.segmentNotFound"), 404);
const companyNotFound = () => new ProspectsError(copy("growth.server.errors.companyNotFound"), 404);

// ── Availability ──────────────────────────────────────────────────────────

export function availability(): SourceAvailability {
    return {
        ...searchSourceAvailability(describeSearchSetup()),
        place: isPlaceSearchConfigured(),
        trade: isTradeDataConfigured(),
        screening: resolveComplianceProvider() !== null,
    };
}

/** Keyless sources (OpenStreetMap) and sample data are always on; keyed ones when configured. */
function sourcesOn(avail: SourceAvailability): number {
    return (
        [avail.web, avail.lookalike, avail.place, avail.trade, avail.screening].filter(Boolean)
            .length + 2
    );
}

// ── Loading ───────────────────────────────────────────────────────────────

interface SegmentData {
    program: ProgramRecord;
    items: PartnerListItem[];
    runs: RunRecord[];
    latest: RunRecord | null;
    rowCtx: RowContext;
    rows: CompanyRow[];
}

async function loadSegment(ctx: ProspectsCtx, programId: string): Promise<SegmentData> {
    const program = await getProgram(programId, ctx.companyId);
    if (!program) throw segmentNotFound();
    const [items, runs, exclusions] = await Promise.all([
        listPartners(ctx.companyId, { programId, limit: 500, orderBy: "fit" }),
        listRuns(ctx.companyId, { programId, limit: 50 }),
        listExclusions(ctx.companyId, programId),
    ]);
    const latest = latestCompleted(runs);
    const rowCtx: RowContext = {
        latestRunId: latest?.id ?? null,
        excludedDomains: new Set(exclusions.domains),
    };
    return { program, items, runs, latest, rowCtx, rows: items.map(i => toCompanyRow(i, rowCtx)) };
}

async function loadItem(
    ctx: ProspectsCtx,
    relationshipId: string
): Promise<{ item: PartnerListItem; relationship: RelationshipRecord }> {
    const relationship = await getRelationship(relationshipId, ctx.companyId);
    if (!relationship) throw companyNotFound();
    const org = await getOrg(relationship.orgId, ctx.companyId);
    if (!org) throw companyNotFound();
    return {
        relationship,
        item: { relationship, org, evidenceCount: 0, stale: isStale(relationship) },
    };
}

// ── Segments ──────────────────────────────────────────────────────────────

export async function listSegments(ctx: ProspectsCtx): Promise<SegmentSummary[]> {
    const programs = await listPrograms(ctx.companyId);
    const on = sourcesOn(availability());
    const out: SegmentSummary[] = [];
    for (const program of programs.filter(p => p.status === "active")) {
        const data = await loadSegment(ctx, program.id);
        out.push(toSegmentSummary(program, data.rows, on));
    }
    return out;
}

export async function getSegment(ctx: ProspectsCtx, programId: string): Promise<SegmentDto> {
    const data = await loadSegment(ctx, programId);
    return toSegment(data.program, data.rows, sourcesOn(availability()));
}

export async function createSegment(
    ctx: ProspectsCtx,
    input: NewSegmentInput
): Promise<SegmentDto> {
    const places = splitPlaces(input.places ?? []);
    // "Worldwide" anywhere in Where wins over the places named beside it: no
    // territory, and the planner picks the countries.
    const worldwide = wantsWorldwide(places);
    const territories: Territory[] = worldwide
        ? []
        : [
              ...(input.countries ?? []).map((c): Territory => ({ country: c.toUpperCase() })),
              ...(await resolvePlaces(
                  places,
                  (await companyHeadquarters(ctx.companyId))?.country ?? null
              )),
          ].filter(
              (t, i, all) =>
                  all.findIndex(o => o.country === t.country && o.region === t.region) === i
          );
    if (!worldwide && territories.length === 0)
        throw new ProspectsError(copy("growth.server.errors.sayWhere"), 400, { field: "places" });
    const programInput: ProgramInput = {
        name: input.name,
        offering: input.offering,
        categories: input.industries,
        hsCodes: [],
        targetTerritories: territories.slice(0, 20),
        partnerKinds: ["customer"],
        constraints: null,
        knownPartnerDomains: [],
        customerDomains: [],
        intent: input.intent ?? "partners",
    };
    const program = await createProgram({
        companyId: ctx.companyId,
        userId: ctx.userId,
        input: programInput,
    });
    return toSegment(program, [], sourcesOn(availability()));
}

/**
 * Several segments at once, from a draft the member reviewed (New segments):
 * each keeps the name it was given and its own kinds of buyer, and all share
 * what you sell, "Not a fit" and the places. The places were looked up once
 * by `checkPlaces` before this, so nothing is geocoded here — not the places
 * and not the headquarters `createSegment` reads for bare city names. All the
 * segments are written in one transaction, or none are. They start active,
 * as `createSegment`'s do, so Find companies can run on them at once.
 *
 * The route has checked the limits; this trusts them.
 */
export async function createSegments(
    ctx: ProspectsCtx,
    input: SegmentBatchInput
): Promise<SegmentDto[]> {
    const territories = input.territories
        .map((t): Territory => {
            const region = t.region?.trim();
            return region
                ? { country: t.country.toUpperCase(), region }
                : { country: t.country.toUpperCase() };
        })
        .filter(
            (t, i, all) =>
                all.findIndex(o => o.country === t.country && o.region === t.region) === i
        );
    // "Not a fit" is stored where the segment's own field puts it (patchSegment's disqualifiers).
    const notFit = input.notFit?.trim();
    const constraints = notFit?.length ? notFit : null;
    const rows = input.segments.map(segment => ({
        id: randomUUID(),
        companyId: ctx.companyId,
        createdByUserId: ctx.userId,
        name: segment.name.trim(),
        offering: input.offering.trim(),
        categories: segment.kinds,
        hsCodes: [],
        targetTerritories: territories,
        // Buyers of what you sell, as createSegment's: never "not a distributor".
        partnerKinds: [CUSTOMER_KIND],
        constraints,
        knownPartnerDomains: [],
        customerDomains: [],
        intent: "partners" as const,
        status: "active" as const,
    }));
    try {
        await db.transaction(async tx => {
            await tx.insert(distributionPrograms).values(rows);
        });
    } catch (err) {
        console.error("[prospects] creating segments failed; none were kept:", err);
        throw new ProspectsError(copy("growth.server.errors.batchFailed"), 500);
    }
    // Read back through the pipeline's own mapping, in the order they were asked for.
    const created = new Map(
        (await listPrograms(ctx.companyId)).map(program => [program.id, program])
    );
    const on = sourcesOn(availability());
    return rows.flatMap(row => {
        const program = created.get(row.id);
        return program ? [toSegment(program, [], on)] : [];
    });
}

/** The headquarters as the company profile states it; null when it says nothing. */
async function headquartersFact(companyId: bigint): Promise<string | null> {
    const [row] = await db
        .select({ metadata: companyMetadata.metadata })
        .from(companyMetadata)
        .where(eq(companyMetadata.companyId, companyId))
        .limit(1);
    const hq = row ? readFact(row.metadata.company?.headquarters) : undefined;
    return typeof hq === "string" && hq.trim() ? hq.trim() : null;
}

/** Where the company itself is, from its profile's headquarters fact; null when unknown. */
async function companyHeadquarters(companyId: bigint): Promise<Territory | null> {
    const hq = await headquartersFact(companyId);
    if (!hq) return null;
    // Read offline only when the geocoder could not be reached: a name it knows
    // is not a place stays unknown, as a typed place does.
    const found = await lookUpPlace(hq);
    if (found.status === "found") return found.place;
    return found.status === "unreachable" ? parsePlace(hq) : null;
}

/** The company's own country, read offline from its headquarters fact: no geocoder call. */
async function companyHomeCountry(companyId: bigint): Promise<string | null> {
    const hq = await headquartersFact(companyId);
    return hq ? (parsePlace(hq)?.country ?? null) : null;
}

/** Nominatim's usage policy: at most one request a second. */
const GEOCODE_PAUSE_MS = 1_100;

/** Places as the member typed them, one per line or ";" ("Baltimore, MD; Netherlands"). */
function splitPlaces(entries: readonly string[]): string[] {
    return entries
        .flatMap(e => e.split(/[;\n]+/))
        .map(e => e.trim())
        .filter(Boolean);
}

/**
 * Each place resolved by OpenStreetMap's geocoder ("Baltimore, MD",
 * "Wilmington, DE", "Netherlands"). A place the geocoder knows nothing about,
 * or only as something other than a place (an office, a building), is
 * refused by name rather than dropped or guessed; only a geocoder that
 * cannot be reached sends a place to the offline reader instead.
 */
async function resolvePlaces(places: readonly string[], home: string | null): Promise<Territory[]> {
    const out: Territory[] = [];
    for (const [i, place] of places.entries()) {
        if (i > 0) await new Promise(resolve => setTimeout(resolve, GEOCODE_PAUSE_MS));
        const found = await lookUpPlace(place, { homeCountry: home });
        if (found.status === "found") {
            out.push(found.place);
            continue;
        }
        const offline = found.status === "unreachable" ? parsePlaces(place, home)[0] : undefined;
        if (offline) {
            out.push(offline);
            continue;
        }
        throw new ProspectsError(
            copy(
                found.status === "unreachable"
                    ? "growth.server.errors.placeUnreadable"
                    : "growth.server.errors.placeNotFound",
                { place }
            ),
            400,
            { field: "places" }
        );
    }
    return out;
}

/** Words too common in place names to show two places are the same one. */
const PLACE_FILLER = new Set([
    "the",
    "of",
    "and",
    "de",
    "del",
    "la",
    "le",
    "el",
    "du",
    "da",
    "di",
    "do",
    "van",
    "von",
    "der",
    "den",
    "city",
]);

/** The words of a place, case and accents folded: "São Paulo" → sao, paulo. */
function placeWords(value: string): Set<string> {
    return new Set(
        value
            .normalize("NFKD")
            .replace(/\p{M}/gu, "")
            .toLowerCase()
            .split(/[^\p{L}\p{N}]+/u)
            .filter(word => word.length > 1 && !PLACE_FILLER.has(word))
    );
}

/**
 * Whether what the geocoder found is recognisably the place typed: its label
 * shares a word with it ("Baltimore, MD" → "Baltimore, United States"), or
 * the text is a country by code or short name ("UK", "USA") and the find is
 * that country. "fda" found as "Tchien, Liberia" is neither.
 */
export function recognisablySame(typed: string, found: Territory, label: string): boolean {
    const words = placeWords(typed);
    for (const word of placeWords(label)) if (words.has(word)) return true;
    const read = parsePlace(typed);
    return read !== null && !read.region && read.country === found.country;
}

const ENGLISH_COUNTRY_NAMES = new Intl.DisplayNames(["en"], { type: "region" });

/**
 * A checked place as the member reads it: "Baltimore, United States". The
 * offline table names the usual markets; any other country by its English
 * name ("LR" → Liberia) rather than its code.
 */
function checkedPlaceLabel(territory: Territory): string {
    const label = placeLabel(territory);
    if (!label.endsWith(territory.country)) return label;
    let country = territory.country;
    try {
        country = ENGLISH_COUNTRY_NAMES.of(territory.country) ?? country;
    } catch {
        // Not a code Intl knows: keep the code.
    }
    return territory.region ? `${territory.region}, ${country}` : country;
}

/**
 * Each place looked up once, before any segment is made from them, so the
 * member sees what each was found as and settles the doubtful ones first.
 * Same geocoder and same pause between calls as `createSegment`; a bare city
 * is tried in the company's own country first, which is read from its
 * headquarters offline (no extra lookup). When the geocoder finds nothing (or
 * cannot be reached) only a plain country ("Germany", "NL") is read offline;
 * anything else is "notFound" rather than guessed. The same place typed twice
 * is looked up once. Answers in the order asked.
 */
export async function checkPlaces(
    ctx: ProspectsCtx,
    places: readonly string[]
): Promise<CheckedPlace[]> {
    const home = await companyHomeCountry(ctx.companyId);
    const key = (place: string) => place.trim().toLowerCase();
    const found = new Map<string, Territory | null>();
    for (const place of places) {
        if (found.has(key(place))) continue;
        if (found.size > 0) await new Promise(resolve => setTimeout(resolve, GEOCODE_PAUSE_MS));
        const geocoded = await geocodePlace(place.trim(), { homeCountry: home });
        const offline = geocoded ? null : parsePlace(place.trim());
        found.set(key(place), geocoded ?? (offline && !offline.region ? offline : null));
    }
    return places.map((input): CheckedPlace => {
        const territory = found.get(key(input)) ?? null;
        if (!territory) return { input, status: "notFound", label: null, territory: null };
        const label = checkedPlaceLabel(territory);
        return {
            input,
            status: recognisablySame(input, territory, label) ? "ok" : "weak",
            label,
            territory,
        };
    });
}

/** The company profile's description, the last resort for "what you sell"; null when it has none. */
export async function profileOffering(ctx: ProspectsCtx): Promise<string | null> {
    const { data: identity } = await getCompanyIdentity({ companyId: Number(ctx.companyId) });
    return identity.description.trim() || null;
}

/**
 * A first segment drafted from the company's profile: what it sells (its
 * description) and where it is (its headquarters). Who buys is left to the
 * member — the seller's own industry says nothing about its customers'.
 */
export async function suggestSegment(ctx: ProspectsCtx): Promise<SegmentSuggestion> {
    const [{ data: identity }, hq] = await Promise.all([
        getCompanyIdentity({ companyId: Number(ctx.companyId) }),
        companyHeadquarters(ctx.companyId),
    ]);
    const offering = identity.description.trim();
    return {
        offering,
        place: hq ? placeLabel(hq) : null,
        basis: { profile: offering.length > 0, headquarters: hq !== null },
    };
}

function parseTerritory(value: string): Territory | null {
    const [country, region] = value.split(":").map(s => s.trim());
    if (!country || country.length !== 2) return null;
    return region ? { country: country.toUpperCase(), region } : { country: country.toUpperCase() };
}

/** Refuses an edit over the limits a new segment has, naming the answer and the limit. */
function tooLongForSegment(answers: Parameters<typeof segmentLimitProblems>[0]): void {
    const [problem] = segmentLimitProblems(answers);
    if (!problem) return;
    throw new ProspectsError(
        copy(`growth.server.errors.${problem.key}`, { count: problem.count, max: problem.max }),
        400,
        { field: problem.field }
    );
}

export async function patchSegment(
    ctx: ProspectsCtx,
    programId: string,
    fields: Record<string, string | string[]>
): Promise<SegmentDto> {
    const patch: ProgramPatch = {};
    for (const [key, value] of Object.entries(fields)) {
        const list = Array.isArray(value)
            ? value
            : value
                  .split(",")
                  .map(s => s.trim())
                  .filter(Boolean);
        const text = Array.isArray(value) ? value.join(", ") : value;
        switch (key) {
            case "offering":
                if (text.trim()) {
                    tooLongForSegment({ offering: text.trim() });
                    patch.offering = text.trim();
                }
                break;
            case "industries":
                tooLongForSegment({ industries: list });
                patch.categories = list;
                break;
            case "geographies": {
                if (wantsWorldwide(list)) {
                    patch.targetTerritories = [];
                    break;
                }
                const territories = list
                    .map(parseTerritory)
                    .filter((t): t is Territory => t !== null);
                if (territories.length === 0)
                    throw new ProspectsError(copy("growth.server.errors.countryCodes"), 400);
                patch.targetTerritories = territories;
                break;
            }
            case "disqualifiers":
                patch.constraints = text.trim() || null;
                break;
            case "seedDomains": {
                const parsed = parseCustomerDomains(list);
                const bad = parsed.invalid[0];
                if (bad !== undefined)
                    throw new ProspectsError(
                        copy("growth.server.errors.customerDomainInvalid", { value: bad }),
                        400
                    );
                if (parsed.tooMany)
                    throw new ProspectsError(
                        copy("growth.server.errors.customerDomainsTooMany", {
                            max: MAX_CUSTOMER_DOMAINS,
                        }),
                        400
                    );
                patch.customerDomains = parsed.domains;
                break;
            }
            default:
                break;
        }
    }
    // Only a segment of customers may look anywhere: a program that recruits
    // resellers plans per territory, as the Distribution edit route insists.
    if (patch.targetTerritories?.length === 0) {
        const current = await getProgram(programId, ctx.companyId);
        if (!current) throw segmentNotFound();
        if (!looksForCustomers(segmentKinds(current)))
            throw new ProspectsError(copy("growth.server.errors.worldwideResellers"), 400, {
                field: "geographies",
            });
    }
    const program = await updateProgram(programId, ctx.companyId, patch);
    if (!program) throw segmentNotFound();
    const data = await loadSegment(ctx, programId);
    return toSegment(data.program, data.rows, sourcesOn(availability()));
}

// ── Home ──────────────────────────────────────────────────────────────────

export async function getHome(ctx: ProspectsCtx, programId: string): Promise<HomeDto> {
    const data = await loadSegment(ctx, programId);
    const dashboard = await getDashboard(ctx.companyId, programId);
    const live = data.rows.filter(r => !r.excluded);
    const todo: TodoItem[] = [];

    const fresh = live.filter(r => r.isNew).sort((a, b) => (b.fit ?? -1) - (a.fit ?? -1));
    const freshHigh = fresh.filter(r => (r.fit ?? 0) >= FIT_THRESHOLD);
    // Keyless profiles rarely clear the live threshold (no brands, no known
    // signal), so a run that found companies still puts them in front of you.
    const toReview = freshHigh.length > 0 ? freshHigh : fresh;
    if (toReview.length > 0)
        todo.push({
            id: "review-new",
            title: `Review ${toReview.length} new ${freshHigh.length > 0 ? "high-fit " : ""}${toReview.length === 1 ? "company" : "companies"} from the last run`,
            detail: toReview
                .slice(0, 3)
                .map(r => r.name)
                .join(", "),
            action: { label: "Review", href: "/companies?view=new" },
            copy: { key: "review", count: toReview.length, highFit: freshHigh.length > 0 },
        });

    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    const due = data.items.filter(
        i =>
            inMotion(i.relationship.stage) &&
            i.relationship.nextActionAt !== null &&
            i.relationship.nextActionAt <= endOfToday
    );
    if (due.length > 0)
        todo.push({
            id: "due",
            title: `${due.length} next ${due.length === 1 ? "step is" : "steps are"} due`,
            detail: due
                .map(i => `${i.org.name}: ${i.relationship.nextAction ?? "follow up"}`)
                .join(" · "),
            action: { label: "Open deals", href: "/deals" },
            copy: {
                key: "due",
                steps: due.map(i => ({
                    name: i.org.name,
                    nextAction: i.relationship.nextAction ?? null,
                })),
            },
        });

    const stale = live.filter(r => r.staleDays !== null);
    if (stale.length > 0)
        todo.push({
            id: "stale",
            title: `${stale.length} ${stale.length === 1 ? "deal has" : "deals have"} gone quiet`,
            detail: stale.map(r => `${r.name} for ${r.staleDays} days`).join(" · "),
            action: { label: "Follow up", href: "/deals" },
            copy: {
                key: "stale",
                deals: stale.map(r => ({ name: r.name, days: r.staleDays ?? 0 })),
            },
        });

    const funnelStages: SalesStage[] = [
        "lead",
        "qualified",
        "contacted",
        "meeting",
        "proposal",
        "negotiating",
        "won",
    ];
    const funnel = funnelStages.map(stage => ({
        stage,
        count: live.filter(r => r.stage === stage).length,
    }));
    // Finished Contacted stints from the stage history: how long it takes a
    // contacted company to agree to a meeting (or leave the funnel).
    const median = dashboard.medianDaysInStage.contacted;

    return {
        segment: toSegmentSummary(data.program, data.rows, sourcesOn(availability())),
        lastRunAt: data.latest
            ? (data.latest.startedAt ?? data.latest.createdAt).toISOString()
            : null,
        todo,
        funnel,
        medianDays:
            median !== undefined
                ? { from: "contacted", to: "meeting", days: Math.round(median) }
                : null,
        yield: data.latest?.summary
            ? data.latest.summary.sources.map(s => toYield(s, data.latest!.options.mode))
            : [],
        fresh: fresh.slice(0, 4),
    };
}

// ── Companies ─────────────────────────────────────────────────────────────

export async function listCompanies(
    ctx: ProspectsCtx,
    programId: string,
    params: { view: CompaniesView; q: string; sort: CompaniesSort }
): Promise<{ companies: CompanyRow[]; counts: Record<CompaniesView, number> }> {
    const data = await loadSegment(ctx, programId);
    const views: CompaniesView[] = ["all", "new", "highfit", "uncontacted", "excluded"];
    const counts = Object.fromEntries(
        views.map(v => [v, data.rows.filter(r => viewMatches(r, v)).length])
    ) as Record<CompaniesView, number>;
    const companies = sortRows(
        data.rows.filter(r => viewMatches(r, params.view) && searchMatches(r, params.q)),
        params.sort
    );
    return { companies, counts };
}

export async function getCompany(
    ctx: ProspectsCtx,
    relationshipId: string
): Promise<CompanyDetail> {
    const { item, relationship } = await loadItem(ctx, relationshipId);
    const [evidence, events, agreements, runs, exclusions] = await Promise.all([
        listEvidenceForOrg(ctx.companyId, relationship.orgId),
        listEvents(ctx.companyId, relationship.id),
        listAgreements(ctx.companyId, relationship.id),
        listRuns(ctx.companyId, { programId: relationship.programId, limit: 50 }),
        listExclusions(ctx.companyId, relationship.programId),
    ]);
    const rowCtx: RowContext = {
        latestRunId: latestCompleted(runs)?.id ?? null,
        excludedDomains: new Set(exclusions.domains),
    };
    return toCompanyDetail(
        { ...item, evidenceCount: evidence.length },
        evidence,
        events,
        agreements.length > 0,
        ctx.userId,
        rowCtx
    );
}

/**
 * Excluding a company adds its domain to the program's exclusion list (so
 * discovery never proposes it again) and parks the deal as declined.
 * Including reverses both.
 */
export async function setExcluded(
    ctx: ProspectsCtx,
    ids: string[],
    excluded: boolean
): Promise<number> {
    let updated = 0;
    for (const id of ids) {
        const relationship = await getRelationship(id, ctx.companyId);
        if (!relationship) continue;
        const [org, program] = await Promise.all([
            getOrg(relationship.orgId, ctx.companyId),
            getProgram(relationship.programId, ctx.companyId),
        ]);
        if (!org || !program) continue;
        const domains = new Set(program.knownPartnerDomains);
        if (org.domain) {
            if (excluded) domains.add(org.domain);
            else domains.delete(org.domain);
            await updateProgram(program.id, ctx.companyId, { knownPartnerDomains: [...domains] });
        }
        const target = excluded ? "lost" : "lead";
        if (
            relationship.stage !== target &&
            ALLOWED_TRANSITIONS[relationship.stage].includes(target)
        ) {
            await transitionStage({
                companyId: ctx.companyId,
                relationshipId: id,
                to: target,
                actorUserId: ctx.userId,
            });
        }
        await addEvent({
            companyId: ctx.companyId,
            relationshipId: id,
            type: "note",
            payload: {
                text: excluded
                    ? "Excluded from Prospects runs."
                    : "Included in Prospects runs again.",
            },
            actorUserId: ctx.userId,
            touch: false,
        });
        updated += 1;
    }
    return updated;
}

// ── Deals ─────────────────────────────────────────────────────────────────

export interface DealPatch {
    stage?: SalesStage;
    ownerName?: string | null;
    nextStep?: string | null;
    nextStepAt?: string | null;
}

export async function patchDeal(
    ctx: ProspectsCtx,
    relationshipId: string,
    patch: DealPatch
): Promise<DealDto> {
    let { relationship } = await loadItem(ctx, relationshipId);
    const ownerUserId =
        patch.ownerName === undefined
            ? undefined
            : patch.ownerName === "You"
              ? ctx.userId
              : patch.ownerName === ""
                ? null
                : patch.ownerName;
    const nextActionAt =
        patch.nextStepAt === undefined
            ? undefined
            : patch.nextStepAt === null
              ? null
              : new Date(patch.nextStepAt);
    const nextAction =
        patch.nextStep === undefined ? undefined : patch.nextStep === "" ? null : patch.nextStep;

    if (patch.stage && patch.stage !== relationship.stage) {
        relationship = await transitionStage({
            companyId: ctx.companyId,
            relationshipId,
            to: patch.stage,
            actorUserId: ctx.userId,
            ownerUserId,
            nextAction,
            nextActionAt,
        });
    } else {
        const fields: Parameters<typeof updateRelationship>[2] = {};
        if (ownerUserId !== undefined) fields.ownerUserId = ownerUserId;
        if (nextAction !== undefined) fields.nextAction = nextAction;
        if (nextActionAt !== undefined) fields.nextActionAt = nextActionAt;
        if (Object.keys(fields).length > 0) {
            const updated = await updateRelationship(relationshipId, ctx.companyId, fields);
            if (!updated) throw companyNotFound();
            relationship = updated;
            if (ownerUserId) {
                await addEvent({
                    companyId: ctx.companyId,
                    relationshipId,
                    type: "owner_changed",
                    payload: { ownerUserId },
                    actorUserId: ctx.userId,
                    touch: false,
                });
            }
            if (nextAction !== undefined || nextActionAt !== undefined) {
                await addEvent({
                    companyId: ctx.companyId,
                    relationshipId,
                    type: "next_action_set",
                    payload: {
                        nextAction: relationship.nextAction,
                        nextActionAt: relationship.nextActionAt,
                    },
                    actorUserId: ctx.userId,
                    touch: false,
                });
            }
        }
    }
    const [org, agreements] = await Promise.all([
        getOrg(relationship.orgId, ctx.companyId),
        listAgreements(ctx.companyId, relationshipId),
    ]);
    if (!org) throw companyNotFound();
    return toDeal(
        { relationship, org, evidenceCount: 0, stale: isStale(relationship) },
        agreements.length > 0,
        ctx.userId
    );
}

export async function listDeals(ctx: ProspectsCtx, programId: string): Promise<DealRow[]> {
    const data = await loadSegment(ctx, programId);
    const out: DealRow[] = [];
    for (const item of data.items) {
        const row = toCompanyRow(item, data.rowCtx);
        if (row.excluded) continue;
        // Only the won check needs the agreement; skip the query elsewhere.
        const hasAgreement =
            item.relationship.stage === "negotiating" ||
            item.relationship.stage === "proposal" ||
            item.relationship.stage === "nurture"
                ? (await listAgreements(ctx.companyId, item.relationship.id)).length > 0
                : false;
        out.push({
            ...toDeal(item, hasAgreement, ctx.userId),
            companyName: item.org.name,
            domain: item.org.domain,
            fit: item.relationship.fitScore,
            fitThreshold: FIT_THRESHOLD,
        });
    }
    return out;
}

// ── People ────────────────────────────────────────────────────────────────

export async function listPeople(
    ctx: ProspectsCtx,
    programId: string,
    params: { q: string; status: EmailStatusKind | null }
): Promise<PersonRow[]> {
    const data = await loadSegment(ctx, programId);
    let people = data.items.flatMap(item => {
        const blocked = excludedBlock(toCompanyRow(item, data.rowCtx));
        return contactPeople(
            item.relationship,
            item.org,
            blocked?.reason ?? null,
            blocked?.copy ?? null
        );
    });
    if (params.status) people = people.filter(p => p.emailStatus === params.status);
    const q = params.q.trim().toLowerCase();
    if (q)
        people = people.filter(p =>
            [p.name, p.title, p.companyName, p.email ?? ""].some(t => t.toLowerCase().includes(q))
        );
    return people.sort(
        (a, b) => a.companyName.localeCompare(b.companyName) || a.name.localeCompare(b.name)
    );
}

// ── Outreach ──────────────────────────────────────────────────────────────

/**
 * One campaign in the email vertical for the selected companies; recipients
 * are the public mailboxes in each dossier. Nothing is sent from here: the
 * email vertical's approval gate owns dispatch. Same four exclusions as the
 * Distribution outreach route.
 */
export async function draftOutreach(
    ctx: ProspectsCtx,
    input: { personIds?: string[]; companyIds?: string[] }
): Promise<OutreachResult> {
    const relationshipIds = [
        ...new Set([
            ...(input.companyIds ?? []),
            ...(input.personIds ?? []).map(id => id.split(":")[0]!),
        ]),
    ];
    if (relationshipIds.length === 0)
        throw new ProspectsError(copy("growth.server.errors.nothingSelected"), 400);

    const recipients: Recipient[] = [];
    const included: string[] = [];
    const skipped: OutreachResult["skipped"] = [];
    const skip = (personId: string, reasonCopy: Copy) =>
        skipped.push({ personId, reason: englishCopy(reasonCopy), reasonCopy });
    let program: ProgramRecord | null = null;
    let excludedDomains = new Set<string>();

    for (const relationshipId of relationshipIds) {
        const relationship = await getRelationship(relationshipId, ctx.companyId);
        if (!relationship) {
            skip(relationshipId, copy("growth.server.outreach.notFound"));
            continue;
        }
        if (!program) {
            program = await getProgram(relationship.programId, ctx.companyId);
            if (!program) throw segmentNotFound();
            excludedDomains = new Set((await listExclusions(ctx.companyId, program.id)).domains);
        }
        if (relationship.programId !== program.id) {
            skip(relationshipId, copy("growth.server.outreach.otherSegment"));
            continue;
        }
        if (relationship.stage === "won" || relationship.stage === "lost") {
            skip(
                relationshipId,
                copy("growth.server.outreach.dealIs", { stage: relationship.stage })
            );
            continue;
        }
        const org = await getOrg(relationship.orgId, ctx.companyId);
        if (!org) {
            skip(relationshipId, copy("growth.server.outreach.companyMissing"));
            continue;
        }
        if (org.domain && excludedDomains.has(org.domain)) {
            skip(relationshipId, copy("growth.server.outreach.excluded", { name: org.name }));
            continue;
        }
        // The same mailboxes People lists (a decision maker with no email is not one).
        const emails = contactEmails(relationship.dossier).filter(
            v =>
                !org.domain ||
                v.toLowerCase().endsWith(`@${org.domain}`) ||
                /^(info|sales|hello|contact|office|purchasing|einkauf|import)@/i.test(v)
        );
        if (emails.length === 0) {
            skip(relationshipId, copy("growth.server.outreach.noMailbox", { name: org.name }));
            continue;
        }
        recipients.push({
            email: emails[0]!,
            name: null,
            company: org.name,
            contextNotes: relationship.dossier?.summary ?? null,
            vars: {
                partner_kind: relationship.kind,
                territory: relationship.territory?.country ?? "",
            },
        });
        included.push(relationshipId);
    }
    if (!program || recipients.length === 0)
        throw new ProspectsError(copy("growth.server.errors.noneContactable"), 409, {
            skipped,
        });

    const prepared = await prepareEmailCampaign({
        companyId: Number(ctx.companyId),
        name: `Prospects outreach — ${program.name} — ${new Date().toISOString().slice(0, 10)}`,
        goal: `Introduce ${program.offering.slice(0, 200)} and ask for a first conversation.`,
        recipients,
        actorUserId: Number.isFinite(Number(ctx.userPk)) ? Number(ctx.userPk) : null,
    });
    for (const relationshipId of included) {
        await addEvent({
            companyId: ctx.companyId,
            relationshipId,
            type: "note",
            payload: {
                text: `Outreach campaign #${prepared.campaign.id} drafted (awaiting approval in Email).`,
                campaignId: prepared.campaign.id,
            },
            actorUserId: ctx.userId,
            ref: String(prepared.campaign.id),
        });
    }
    return { campaignId: String(prepared.campaign.id), people: included.length, skipped };
}

// ── Runs and sources ──────────────────────────────────────────────────────

/**
 * How far a live run's profiling has got, without a progress column: the
 * shortlist is on the run row and each organisation is stamped when its
 * profile lands, so "profiled so far" is the shortlist enriched since the
 * run started. Null once the run has a summary of its own.
 */
export async function runProgress(ctx: ProspectsCtx, run: RunRecord): Promise<RunProgress | null> {
    // Despite its name, the run row's list holds the shortlist's relationship ids.
    const shortlist = new Set(run.candidateOrgIds ?? []);
    if (run.summary || run.status === "failed" || shortlist.size === 0) return null;
    const since = (run.startedAt ?? run.createdAt).getTime();
    const items = await listPartners(ctx.companyId, { programId: run.programId, limit: 500 });
    const profiled = items.filter(
        i =>
            shortlist.has(i.relationship.id) &&
            i.org.lastEnrichedAt !== null &&
            i.org.lastEnrichedAt.getTime() >= since
    ).length;
    return { profiled, shortlisted: shortlist.size };
}

/**
 * People at the companies a finished run shortlisted, counted as People
 * lists them: mailboxes and named decision makers. Zero until the run has a
 * summary.
 */
function peopleInRun(run: RunRecord, items: readonly PartnerListItem[]): number {
    if (!run.summary) return 0;
    const shortlist = new Set(run.candidateOrgIds ?? []);
    return items
        .filter(i => shortlist.has(i.relationship.id))
        .reduce((n, i) => n + contactPeople(i.relationship, i.org, null).length, 0);
}

/**
 * The companies on these finished runs' shortlists, loaded by id: a segment
 * past any page size still counts every shortlisted company's people.
 */
async function shortlistedItems(
    ctx: ProspectsCtx,
    programId: string,
    runs: readonly RunRecord[]
): Promise<PartnerListItem[]> {
    const ids = [...new Set(runs.filter(r => r.summary).flatMap(r => r.candidateOrgIds ?? []))];
    if (ids.length === 0) return [];
    return listPartners(ctx.companyId, { programId, relationshipIds: ids, limit: ids.length });
}

/** `peopleInRun` for one run, loading its shortlisted companies only when it has finished. */
export async function runPeople(ctx: ProspectsCtx, run: RunRecord): Promise<number> {
    if (!run.summary) return 0;
    return peopleInRun(run, await shortlistedItems(ctx, run.programId, [run]));
}

export async function listRunDtos(ctx: ProspectsCtx, programId: string): Promise<RunDto[]> {
    const runs = await listRuns(ctx.companyId, { programId, limit: 50 });
    const items = await shortlistedItems(ctx, programId, runs);
    return Promise.all(
        runs.map(async run => toRunDto(run, await runProgress(ctx, run), peopleInRun(run, items)))
    );
}

export async function listSources(ctx: ProspectsCtx, programId: string): Promise<SourceRow[]> {
    const runs = await listRuns(ctx.companyId, { programId, limit: 50 });
    return sourceRows(availability(), latestCompleted(runs));
}

export { StageTransitionError };
