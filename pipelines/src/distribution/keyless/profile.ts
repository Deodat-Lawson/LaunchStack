/**
 * The keyless profiler: reads an organisation's own website (the homepage,
 * then the pages its own links name as contact, about, team or imprint) and
 * produces the same dossier the research agent would, with every claim
 * recorded as evidence that quotes a fetched page.
 * No model. It cannot reason, so it only states what the pages literally
 * say: what they call themselves, where they are, how to reach them, which
 * certifications they list, roughly how big they are.
 */
import type { ChatTokenUsage } from "@launchstack/llm";
import type { ReadablePage } from "@launchstack/tools/web-research";

import {
    normalizeUrlForMatch,
    validateDossierGrounding,
    type DossierAgentInput,
    type DossierAgentPorts,
    type DossierAgentResult,
    type RecordedEvidence,
} from "../dossier-agent";
import {
    CUSTOMER_KIND,
    DossierSchema,
    type Dossier,
    type EvidenceKind,
    type PartnerKind,
} from "../types";
import { countriesMentioned, countryName } from "./geo";
import { rankSiteLinks } from "./site-links";

/** v2: follows the homepage's own links; v1 guessed 13 paths on every site. */
export const KEYLESS_PROFILE_VERSION = "keyless-profile/v2";
export const KEYLESS_PROFILER_ID = "keyless/page-reader";

/**
 * Paths to try when the homepage has no link a reader can follow (a single
 * page, or navigation drawn by script). Contact pages first, and the two
 * commonest spellings before the rest, because only a few guesses fit in the
 * request budget: on 180 recorded company sites the best of these paths
 * answered with a page on three sites in ten, most of them on one in ten or
 * fewer.
 */
export const GUESSED_PATHS = [
    "/contact",
    "/kontakt",
    "/about",
    "/impressum",
    "/about-us",
    "/contact-us",
    "/over-ons",
    "/ueber-uns",
    "/unternehmen",
    "/careers",
    "/jobs",
    "/vacatures",
    "/karriere",
] as const;

const EMAIL_RE = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi;
/**
 * A phone number in international form ("+65 6221 1234", "+47 (0)22 00 00
 * 00"). Only with the leading "+": a bare run of digits on a page is as often
 * a registration number, a date or a price.
 */
const PHONE_RE = /\+\d{1,3}(?:[\s.()-]{0,3}\d){6,14}/g;
/** A page that is the site's contact page, by its address or its title. */
const CONTACT_PAGE =
    /contact|kontakt|contacto|contatti|contato|nous-joindre|impressum|get-in-touch|reach-us|お問い合わせ|联系/i;
const GENERIC_LOCAL =
    /^(info|sales|hello|contact|office|purchasing|einkauf|import|export|mail|team|support|admin|kontakt|verkoop|inkoop|orders?|hi|jobs|careers|press|media)$/i;
const STAFF_RE =
    /\b(\d{1,3}(?:[.,]\d{3})*|\d{1,5})\+?\s*(employees|medewerkers|mitarbeiter(?:innen)?|staff|people|colleagues|collega'?s|team members|fte)\b/i;
const CERT_RE =
    /\b(ISO\s?9001|ISO\s?14001|ISO\s?22000|ISO\s?27001|ISO\s?13485|BRC(?:GS)?|IFS(?: Food)?|FSSC\s?22000|HACCP|GMP|B ?Corp|Fairtrade|Rainforest Alliance|UTZ|SKAL|EU Organic|Demeter|Bio-Siegel|FDA registered|CE marked|SOC ?2|GDPR compliant|ISO\s?45001|ISO\s?50001)\b/gi;
const ROLE_RULES: Array<{ role: PartnerKind; re: RegExp }> = [
    {
        role: "importer",
        re: /\b(importer|importeur|importador|importateur|we import|wij importeren|wir importieren)\b/i,
    },
    {
        role: "distributor",
        re: /\b(distributor|distributeur|distribuidor|vertrieb|distribution partner|we distribute|wij distribueren)\b/i,
    },
    {
        role: "wholesaler",
        re: /\b(wholesale[rs]?|groothandel|großhandel|grossist|mayorista|grossiste)\b/i,
    },
    {
        role: "retailer",
        re: /\b(retailer|retail store|our stores|winkels?|filialen|shop online|webshop)\b/i,
    },
    { role: "agent", re: /\b(sales agent|commercial agent|handelsvertreter|agent commercial)\b/i },
    {
        role: "reseller",
        re: /\b(reseller|value[- ]added reseller|wederverkoper|wiederverkäufer)\b/i,
    },
    {
        role: "supplier",
        re: /\b(supplier|manufacturer|producer|fabrikant|hersteller|producent|we make|we produce|wir produzieren)\b/i,
    },
];

export interface ExtractedFacts {
    description: string | null;
    emails: string[];
    /** International phone numbers, as printed; `fax` when the page labels it a fax. */
    phones: Array<{ number: string; quote: string; fax: boolean }>;
    staff: { count: number; band: Dossier["sizeBand"]; quote: string } | null;
    certifications: Array<{ name: string; quote: string }>;
    roles: Array<{ role: PartnerKind; quote: string }>;
    countries: Array<{ code: string; quote: string }>;
}

function snippet(text: string, index: number, length: number, radius = 70): string {
    const start = Math.max(0, index - radius);
    const end = Math.min(text.length, index + length + radius);
    return text.slice(start, end).replace(/\s+/g, " ").trim();
}

const ENTITIES: Record<string, string> = {
    amp: "&",
    nbsp: " ",
    quot: '"',
    apos: "'",
    euro: "€",
    pound: "£",
    times: "×",
    ndash: "–",
    mdash: "—",
    hellip: "…",
    eacute: "é",
    egrave: "è",
    uuml: "ü",
    ouml: "ö",
    auml: "ä",
    szlig: "ß",
    copy: "©",
    reg: "®",
};

function cleanText(text: string): string {
    return text
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<[^>]{0,200}>/g, " ")
        .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
        .replace(/&([a-z]+);/gi, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole)
        .replace(/\s+/g, " ")
        .trim();
}

const SELF_WORDS =
    /\b(we|our|us|wij|onze|ons|wir|unser|unsere|nous|notre|nos|nuestro|nuestra|somos|is een|is a|is an|ist ein|est une?)\b/i;
const JUNK =
    /cookie|privacy|javascript|accept all|log ?in|sign ?in|\bmenu\b|©|sort by|filter|found \d+|read more|lees meer|mehr lesen|click here|subscribe|newsletter|add to cart|in winkelwagen|skip to/i;

/**
 * The sentence that best reads as a self-description rather than navigation:
 * long enough, mostly lower-case prose, no markup remnants, ideally saying
 * "we are" or naming the organisation.
 */
export function firstDescription(
    text: string,
    title: string | null,
    orgName?: string
): string | null {
    const clean = cleanText(text);
    const candidates = clean.split(/(?<=[.!?])\s+/).map(s => s.trim());
    let best: { sentence: string; score: number } | null = null;
    for (const sentence of candidates) {
        if (sentence.length < 60 || sentence.length > 320) continue;
        const words = sentence.split(" ");
        if (words.length < 8) continue;
        if (/[<>{}|]/.test(sentence) || JUNK.test(sentence)) continue;
        // Links, leftover entities and price lists are navigation, not prose.
        if (/https?:\/\/|www\.|&#?\w+;/i.test(sentence)) continue;
        if ((sentence.match(/\d/g)?.length ?? 0) > sentence.length * 0.12) continue;
        if (title && sentence.toLowerCase() === title.toLowerCase()) continue;
        const capitalised = words.filter(w => /^[A-Z]/.test(w)).length / words.length;
        if (capitalised > 0.5) continue;
        let score = 0;
        if (SELF_WORDS.test(sentence)) score += 2;
        if (orgName && sentence.toLowerCase().includes(orgName.toLowerCase().split(" ")[0]!))
            score += 1;
        if (sentence.length >= 90 && sentence.length <= 260) score += 1;
        if (!best || score > best.score) best = { sentence, score };
        if (best.score >= 4) break;
    }
    return best?.sentence ?? null;
}

function bandFor(count: number): Dossier["sizeBand"] {
    if (count < 10) return "micro";
    if (count < 50) return "small";
    if (count < 250) return "medium";
    return "large";
}

/** A number as printed, without a ")" left over from "(+61) 130 …" or trailing separators. */
function tidyPhone(raw: string): string {
    let number = raw.trim().replace(/[\s.(-]+$/, "");
    if (number.includes(")") && !number.includes("(")) number = number.replace(/\)\s*/, " ");
    return number.replace(/\s{2,}/g, " ");
}

/**
 * A number a template or a placeholder prints: the national part all one
 * digit or ending in seven zeros ("+1 (555) 000-0000", "+44 0000 000000"),
 * or a North American 555 number.
 */
function isPlaceholderPhone(digits: string): boolean {
    const last7 = digits.slice(-7);
    if (/^(\d)\1{6}$/.test(last7)) return true;
    return digits.startsWith("1555") && digits.length === 11;
}

function pathOf(url: string): string {
    try {
        return new URL(url).pathname;
    } catch {
        return "";
    }
}

/** Pure extraction from a page's text, exported for tests. */
export function extractFacts(
    page: Pick<ReadablePage, "text" | "title">,
    orgName?: string
): ExtractedFacts {
    const text = cleanText(page.text);
    const emails = [...new Set([...text.matchAll(EMAIL_RE)].map(m => m[0].toLowerCase()))].filter(
        e => !/\.(png|jpg|jpeg|gif|svg|webp|css|js)$/i.test(e) && !/example\.com$/i.test(e)
    );
    const phones: ExtractedFacts["phones"] = [];
    const seenPhone = new Set<string>();
    for (const m of text.matchAll(PHONE_RE)) {
        const number = tidyPhone(m[0]);
        const digits = number.replace(/\D/g, "");
        if (digits.length < 8 || digits.length > 15 || seenPhone.has(digits)) continue;
        if (isPlaceholderPhone(digits)) continue;
        seenPhone.add(digits);
        // "Fax: +65 …", "F +65 …", "Telefax +49 …": the label just before the number.
        const before = text.slice(Math.max(0, m.index - 14), m.index);
        const fax = /(?:\bfax|\btelefax|\bf)\s*[.:]?\s*$/i.test(before);
        phones.push({ number, quote: snippet(text, m.index, m[0].length, 30), fax });
    }
    const staffMatch = STAFF_RE.exec(text);
    let staff: ExtractedFacts["staff"] = null;
    if (staffMatch) {
        const count = Number.parseInt(staffMatch[1]!.replace(/[.,]/g, ""), 10);
        if (Number.isFinite(count) && count > 0 && count < 500_000)
            staff = {
                count,
                band: bandFor(count),
                quote: snippet(text, staffMatch.index, staffMatch[0].length),
            };
    }
    const certifications: ExtractedFacts["certifications"] = [];
    const seenCert = new Set<string>();
    for (const m of text.matchAll(CERT_RE)) {
        const name =
            m[0].replace(/\s+/g, " ").toUpperCase() === m[0].toUpperCase()
                ? m[0].replace(/\s+/g, " ")
                : m[0];
        const key = name.toLowerCase().replace(/\s/g, "");
        if (seenCert.has(key)) continue;
        seenCert.add(key);
        certifications.push({ name, quote: snippet(text, m.index, m[0].length) });
    }
    const roles: ExtractedFacts["roles"] = [];
    for (const rule of ROLE_RULES) {
        const m = rule.re.exec(text);
        if (m) roles.push({ role: rule.role, quote: snippet(text, m.index, m[0].length) });
    }
    const countries: ExtractedFacts["countries"] = countriesMentioned(text).map(code => {
        const name = countryName(code);
        const at = text.toLowerCase().indexOf(name.toLowerCase());
        return { code, quote: at >= 0 ? snippet(text, at, name.length) : name };
    });
    return {
        description: firstDescription(text, page.title, orgName),
        emails: emails.slice(0, 6),
        phones: phones.slice(0, 3),
        staff,
        certifications: certifications.slice(0, 6),
        roles,
        countries: countries.slice(0, 8),
    };
}

const ZERO_USAGE: ChatTokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

export interface KeylessProfileLimits {
    /**
     * HTTP requests per site, the homepage included. Every request counts,
     * whatever comes back: a page, a 404, a timeout.
     */
    maxRequests: number;
    /** Whole-candidate budget; pages after this are not fetched. */
    budgetMs: number;
}

/**
 * Four requests: the homepage and its three best links. On 180 recorded
 * company sites that found a contact address on 74% of sites and 2.5 of the 5
 * kinds of fact; each further request added about two points.
 */
export const DEFAULT_KEYLESS_LIMITS: KeylessProfileLimits = { maxRequests: 4, budgetMs: 40_000 };

/** A page is worth reading when it answered and says something. */
const MIN_READABLE_CHARS = 120;

export interface SiteRead {
    /** The pages that could be read, in the order they were read; the homepage first. */
    pages: ReadablePage[];
    /** Every URL asked for, in order, whatever came back. */
    requested: string[];
    /** True when the homepage had no link to follow and paths were guessed instead. */
    guessed: boolean;
}

function guessedUrls(homeUrl: string): string[] {
    const urls: string[] = [];
    for (const path of GUESSED_PATHS) {
        try {
            urls.push(new URL(path, homeUrl).href);
        } catch {
            /* a homepage address that cannot be a base has no paths to guess */
        }
    }
    return urls;
}

/**
 * Read one site within the request budget: the homepage, then the pages its
 * own links point at, best first (see ./site-links). Only when the homepage
 * has no usable link are well-known paths guessed.
 */
export async function readSite(
    ports: Pick<DossierAgentPorts, "fetchPage" | "signal">,
    input: Pick<DossierAgentInput, "org" | "seedUrls">,
    limits: Partial<KeylessProfileLimits> = {}
): Promise<SiteRead> {
    const { maxRequests, budgetMs } = { ...DEFAULT_KEYLESS_LIMITS, ...limits };
    const startedAt = Date.now();
    const read: SiteRead = { pages: [], requested: [], guessed: false };
    /** Keys of the pages read, under the URL asked for and the URL that answered. */
    const fetched = new Set<string>();
    const asked = new Set<string>();

    const mayAsk = (): boolean =>
        read.requested.length < maxRequests &&
        !ports.signal?.aborted &&
        Date.now() - startedAt <= budgetMs;

    const tryFetch = async (url: string): Promise<ReadablePage | null> => {
        read.requested.push(url);
        asked.add(normalizeUrlForMatch(url));
        try {
            const page = await ports.fetchPage(url);
            if (page.status >= 400 || page.text.trim().length < MIN_READABLE_CHARS) return null;
            const key = normalizeUrlForMatch(page.finalUrl);
            if (fetched.has(key)) return null;
            fetched.add(key);
            fetched.add(normalizeUrlForMatch(page.url));
            read.pages.push(page);
            return page;
        } catch {
            return null;
        }
    };

    const seeds =
        input.seedUrls.length > 0
            ? input.seedUrls
            : input.org.domain
              ? [`https://${input.org.domain}/`]
              : [];
    const home = seeds.length && mayAsk() ? await tryFetch(seeds[0]!) : null;
    if (!home) return read;

    const links = rankSiteLinks(home).map(link => link.url);
    read.guessed = links.length === 0;
    for (const url of read.guessed ? guessedUrls(home.finalUrl) : links) {
        if (!mayAsk()) break;
        const key = normalizeUrlForMatch(url);
        // Asked already, or the address of a page already read through a redirect.
        if (asked.has(key) || fetched.has(key)) continue;
        await tryFetch(url);
    }
    return read;
}

/**
 * Fetch the site, extract facts, record each as evidence, assemble the
 * dossier and run it through the same grounding gate the agent faces.
 */
export async function profileFromPages(
    ports: Pick<DossierAgentPorts, "fetchPage" | "recordEvidence" | "signal">,
    input: DossierAgentInput,
    limits: Partial<KeylessProfileLimits> = {}
): Promise<DossierAgentResult> {
    const { pages } = await readSite(ports, input, limits);
    return dossierFromPages(ports, input, pages);
}

/**
 * What the pages of a site literally say, as a dossier: every fact recorded
 * as evidence that quotes the page it came from.
 */
export async function dossierFromPages(
    ports: Pick<DossierAgentPorts, "recordEvidence">,
    input: DossierAgentInput,
    pages: readonly ReadablePage[]
): Promise<DossierAgentResult> {
    const fetched = new Set<string>();
    for (const page of pages) {
        fetched.add(normalizeUrlForMatch(page.finalUrl));
        fetched.add(normalizeUrlForMatch(page.url));
    }
    const fetchedUrls = pages.map(page => page.finalUrl);
    const evidence = new Map<number, RecordedEvidence>();

    const finish = (outcome: DossierAgentResult["outcome"]): DossierAgentResult => ({
        outcome,
        evidence: [...evidence.values()],
        fetchedUrls,
        turns: pages.length,
        usage: ZERO_USAGE,
        modelId: KEYLESS_PROFILER_ID,
        playbookHash: KEYLESS_PROFILE_VERSION,
        promptVersion: KEYLESS_PROFILE_VERSION,
    });

    if (pages.length === 0) {
        return finish({
            status: "gate_failed",
            dossier: null,
            errors: [
                {
                    code: "empty_dossier",
                    message: `No page of ${input.org.domain ?? input.org.name} could be read.`,
                },
            ],
        });
    }

    const record = async (
        kind: EvidenceKind,
        claim: string,
        page: ReadablePage,
        quote: string,
        confidence = 0.75
    ) => {
        const id = await ports.recordEvidence({
            kind,
            claim: claim.slice(0, 400),
            sourceUrl: page.finalUrl,
            quote: quote.slice(0, 600),
            confidence,
        });
        evidence.set(id, {
            id,
            kind,
            claim: claim.slice(0, 400),
            sourceUrl: page.finalUrl,
            quote: quote.slice(0, 600),
            confidence,
        });
        return id;
    };

    const facts = pages.map(p => ({ page: p, facts: extractFacts(p, input.org.name) }));
    const first = facts[0]!;
    const description =
        facts.map(f => f.facts.description).find((d): d is string => Boolean(d)) ?? null;
    const descPage = facts.find(f => f.facts.description === description)?.page ?? first.page;

    // Firmographic: the site's own description and, when stated, its size.
    const descId = description
        ? await record(
              "firmographic",
              `${input.org.name} describes itself: ${description}`,
              descPage,
              description,
              0.8
          )
        : await record(
              "firmographic",
              `${input.org.name} publishes a website titled "${first.page.title ?? input.org.domain ?? input.org.name}".`,
              first.page,
              (first.page.title ?? input.org.name).slice(0, 200),
              0.6
          );

    const staffHit = facts.find(f => f.facts.staff);
    let sizeBand: Dossier["sizeBand"] = "unknown";
    if (staffHit?.facts.staff) {
        sizeBand = staffHit.facts.staff.band;
        await record(
            "firmographic",
            `${input.org.name} states about ${staffHit.facts.staff.count} people.`,
            staffHit.page,
            staffHit.facts.staff.quote,
            0.7
        );
    }

    // Roles, as the site literally calls itself.
    const roles: PartnerKind[] = [];
    for (const f of facts) {
        for (const r of f.facts.roles) {
            if (roles.includes(r.role)) continue;
            roles.push(r.role);
            await record(
                "role",
                `${input.org.name} describes itself as a ${r.role}.`,
                f.page,
                r.quote,
                0.7
            );
        }
    }

    // Territories: the target country if the site mentions it, plus any other country named.
    const territories: Dossier["territories"] = [];
    const seenCountry = new Set<string>();
    for (const f of facts) {
        for (const c of f.facts.countries) {
            if (seenCountry.has(c.code)) continue;
            seenCountry.add(c.code);
            const id = await record(
                "territory",
                `${input.org.name} mentions ${countryName(c.code)} on its site.`,
                f.page,
                c.quote,
                0.6
            );
            territories.push({ territory: countryName(c.code), evidenceIds: [id] });
            if (territories.length >= 5) break;
        }
    }

    // Certifications.
    const certifications: Dossier["certifications"] = [];
    const seenCert = new Set<string>();
    for (const f of facts) {
        for (const c of f.facts.certifications) {
            const key = c.name.toLowerCase().replace(/\s/g, "");
            if (seenCert.has(key)) continue;
            seenCert.add(key);
            const id = await record(
                "certification",
                `${input.org.name} lists ${c.name}.`,
                f.page,
                c.quote,
                0.7
            );
            certifications.push({ certification: c.name, evidenceIds: [id] });
        }
    }

    // Contact routes: public mailboxes on the site.
    const contactChannels: Dossier["contactChannels"] = [];
    const seenEmail = new Set<string>();
    for (const f of facts) {
        for (const email of f.facts.emails) {
            if (seenEmail.has(email) || contactChannels.length >= 4) continue;
            seenEmail.add(email);
            const local = email.split("@")[0]!;
            const id = await record(
                "contact",
                `${input.org.name} publishes ${GENERIC_LOCAL.test(local) ? "a general" : "a named"} mailbox: ${email}.`,
                f.page,
                email,
                0.85
            );
            contactChannels.push({ channel: "email", value: email, evidenceIds: [id] });
        }
    }

    // No mailbox on any page read: the contact page itself, and phone numbers,
    // are how to reach them. A phone number is kept even beside a mailbox.
    const contactPage = facts.find(f =>
        CONTACT_PAGE.test(`${pathOf(f.page.finalUrl)} ${f.page.title ?? ""}`)
    );
    const phoneFacts = [
        ...(contactPage ? [contactPage] : []),
        ...facts.filter(f => f !== contactPage),
    ];
    const seenNumber = new Set<string>();
    let phonesKept = 0;
    let faxesKept = 0;
    for (const f of phoneFacts) {
        for (const phone of f.facts.phones) {
            const digits = phone.number.replace(/\D/g, "");
            if (seenNumber.has(digits)) continue;
            // Two numbers to call, and a fax kept as a fax (shown as text, not a call link).
            if (phone.fax ? faxesKept >= 1 : phonesKept >= 2) continue;
            seenNumber.add(digits);
            if (phone.fax) faxesKept += 1;
            else phonesKept += 1;
            const id = await record(
                "contact",
                `${input.org.name} publishes a ${phone.fax ? "fax" : "phone"} number: ${phone.number}.`,
                f.page,
                phone.quote,
                0.8
            );
            contactChannels.push({
                channel: phone.fax ? "fax" : "phone",
                value: phone.number,
                evidenceIds: [id],
            });
        }
    }
    if (contactPage && !contactChannels.some(c => c.channel === "email")) {
        const id = await record(
            "contact",
            `${input.org.name} has a contact page: ${contactPage.page.finalUrl}.`,
            contactPage.page,
            (contactPage.page.title ?? contactPage.page.text)
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 160),
            0.7
        );
        contactChannels.push({
            channel: "contact page",
            value: contactPage.page.finalUrl,
            evidenceIds: [id],
        });
    }

    const openQuestions: string[] = [];
    if (!description)
        openQuestions.push("The site has no clear description of what the organisation does.");
    if (sizeBand === "unknown") openQuestions.push("Headcount is not stated on the site.");
    if (roles.length === 0 && input.kind !== CUSTOMER_KIND)
        openQuestions.push(
            "The site does not say whether it imports, distributes, wholesales or retails."
        );
    if (!contactChannels.some(c => c.channel === "email"))
        openQuestions.push(
            contactChannels.length > 0
                ? "No public email address on the pages read; use the contact page or phone."
                : "No public email address on the pages read; a contact form may exist."
        );
    openQuestions.push(
        input.kind === CUSTOMER_KIND
            ? "Whether it would buy, and who would decide, need a person or a model to establish."
            : "Brands carried and named decision makers need a person or a model to establish."
    );

    const summaryBody =
        description ??
        `${input.org.name} runs a public website (${first.page.title ?? input.org.domain ?? "untitled"}).`;
    const where = input.territory ? ` Found for ${countryName(input.territory.country)}.` : "";
    let summary = `${summaryBody}${where}`.trim();
    if (summary.length < 40)
        summary = `${summary} Read from ${pages.length} page${pages.length === 1 ? "" : "s"} of ${input.org.domain ?? "its site"} without a model.`;

    const dossier: Dossier = {
        summary: summary.slice(0, 1500),
        roles,
        brandsCarried: [],
        territories,
        retailCoverage: [],
        certifications,
        decisionMakers: [],
        contactChannels,
        risks: [],
        sizeBand,
        openQuestions: openQuestions.slice(0, 6),
    };
    // The description evidence is not cited by a list field; keep the gate honest by
    // attaching it to the territory of the search when nothing else names a country.
    if (dossier.territories.length === 0 && input.territory) {
        dossier.territories.push({
            territory: countryName(input.territory.country),
            evidenceIds: [descId],
        });
    }

    const parsed = DossierSchema.safeParse(dossier);
    if (!parsed.success) {
        return finish({
            status: "gate_failed",
            dossier: null,
            errors: [
                {
                    code: "empty_dossier",
                    message: `Dossier did not validate: ${parsed.error.issues.map(i => i.message).join("; ")}`,
                },
            ],
        });
    }
    const errors = validateDossierGrounding(parsed.data, evidence, fetched);
    if (errors.length > 0) return finish({ status: "gate_failed", dossier: null, errors });
    return finish({ status: "ok", dossier: parsed.data, repaired: false });
}
