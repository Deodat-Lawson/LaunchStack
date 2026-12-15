/**
 * Which address outreach may write to for one organisation.
 *
 * A dossier's contact channels come from a model that read the
 * organisation's pages, and a page can tell that model which address to
 * record. So the address is never taken on the dossier's word:
 *  - it must be on the organisation's own domain (or a subdomain of it) —
 *    a role mailbox such as sales@ on someone else's domain is refused;
 *  - it must appear verbatim in a quote the channel cites, and those quotes
 *    were checked against the fetched page when they were recorded.
 * An organisation with no domain on file has nothing to check against, so
 * it gets no outreach until one is known.
 */
import type { Dossier } from "./types";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type OutreachMailbox =
    | { ok: true; email: string }
    | { ok: false; reason: "no_domain" | "no_mailbox" }
    | { ok: false; reason: "off_domain" | "unquoted"; email: string };

function bareDomain(domain: string): string {
    return domain
        .trim()
        .toLowerCase()
        .replace(/^www\./, "")
        .replace(/\.$/, "");
}

/** True when `email` is on `domain` or one of its subdomains. */
export function isOnOrgDomain(email: string, domain: string | null): boolean {
    if (!domain) return false;
    const at = email.lastIndexOf("@");
    if (at < 0) return false;
    const host = bareDomain(email.slice(at + 1));
    const own = bareDomain(domain);
    return own.length > 0 && (host === own || host.endsWith(`.${own}`));
}

export function chooseOutreachMailbox(args: {
    domain: string | null;
    channels: Dossier["contactChannels"];
    /** Evidence id → its recorded quote. */
    quotes: ReadonlyMap<number, string | null>;
}): OutreachMailbox {
    const emails = args.channels
        .map(c => ({ email: c.value.trim(), evidenceIds: c.evidenceIds }))
        .filter(c => EMAIL.test(c.email));
    if (emails.length === 0) return { ok: false, reason: "no_mailbox" };
    if (!args.domain) return { ok: false, reason: "no_domain" };
    const own = emails.filter(c => isOnOrgDomain(c.email, args.domain));
    if (own.length === 0) return { ok: false, reason: "off_domain", email: emails[0]!.email };
    const quoted = own.find(c =>
        c.evidenceIds.some(id =>
            (args.quotes.get(id) ?? "").toLowerCase().includes(c.email.toLowerCase())
        )
    );
    if (!quoted) return { ok: false, reason: "unquoted", email: own[0]!.email };
    return { ok: true, email: quoted.email.toLowerCase() };
}
