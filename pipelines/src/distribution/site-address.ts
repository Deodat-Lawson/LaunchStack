/**
 * A company's web address, as the pipeline meets it: a bare domain from a
 * company index or a directory.
 *
 * - Some sites answer only on `www.` (mol.co.jp): asking for the bare domain
 *   fails before a page arrives, so the reader retries on `www.`.
 * - Some companies' domains no longer exist at all: the index still lists
 *   them. A run asks DNS before it spends a fit check or a research turn on
 *   one, and leaves out a company whose domain and `www.` both do not exist.
 */
import { resolve as dnsResolve } from "node:dns/promises";

import type { ReadablePage } from "@launchstack/tools/web-research";

export type FetchPage = (url: string, signal?: AbortSignal) => Promise<ReadablePage>;

/** The same address on `www.`, or null when it already is or is not a web address. */
export function wwwAddress(url: string): string | null {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname;
    if (host.startsWith("www.") || !host.includes(".") || /^[\d.]+$/.test(host)) return null;
    parsed.hostname = `www.${host}`;
    return parsed.href;
}

/**
 * A page reader that asks again on `www.` when the bare address does not
 * answer: the request fails, or the site's home page answers with an error.
 * Any other page is asked once.
 */
export function withWwwFallback(fetchPage: FetchPage): FetchPage {
    return async (url, signal) => {
        const retry = wwwAddress(url);
        const home = (() => {
            try {
                return new URL(url).pathname === "/";
            } catch {
                return false;
            }
        })();
        try {
            const page = await fetchPage(url, signal);
            if (!retry || !home || page.status < 400) return page;
            try {
                const again = await fetchPage(retry, signal);
                return again.status < 400 ? again : page;
            } catch {
                return page;
            }
        } catch (error) {
            if (!retry || signal?.aborted) throw error;
            return fetchPage(retry, signal);
        }
    };
}

/** Does a domain exist? False only when DNS says the name does not exist. */
export type DomainExists = (domain: string) => Promise<boolean>;

type Resolve = (hostname: string) => Promise<unknown>;

/**
 * DNS saying the name does not exist. Not ENODATA: a name with no IPv4
 * address may still have an IPv6 one, so it is kept.
 */
const NO_SUCH_NAME = new Set(["ENOTFOUND", "ENONAME", "NXDOMAIN"]);

/**
 * DNS asked for the domain and for its `www.`: it exists when either has an
 * address. A lookup that times out or errors otherwise counts as existing, so
 * a slow resolver never drops a real company.
 */
export function createDomainCheck(
    options: { resolve?: Resolve; timeoutMs?: number } = {}
): DomainExists {
    const resolve = options.resolve ?? ((host: string) => dnsResolve(host));
    const timeoutMs = options.timeoutMs ?? 4_000;
    const exists = async (host: string): Promise<boolean> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                resolve(host),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
                }),
            ]);
            return true;
        } catch (error) {
            const code = (error as { code?: string }).code;
            return !(code && NO_SUCH_NAME.has(code));
        } finally {
            if (timer) clearTimeout(timer);
        }
    };
    return async domain => {
        const host = domain
            .trim()
            .toLowerCase()
            .replace(/^www\./, "");
        if (!host) return true;
        if (await exists(host)) return true;
        return exists(`www.${host}`);
    };
}

/**
 * The domains among `domains` that do not exist, asked a few at a time.
 * Empty when no check is given.
 */
export async function missingDomains(
    domains: readonly string[],
    check: DomainExists | null | undefined,
    concurrency = 16
): Promise<Set<string>> {
    const missing = new Set<string>();
    if (!check) return missing;
    const unique = [...new Set(domains.filter(Boolean))];
    for (let i = 0; i < unique.length; i += concurrency) {
        const batch = unique.slice(i, i + concurrency);
        const answers = await Promise.all(batch.map(d => check(d).catch(() => true)));
        batch.forEach((d, j) => {
            if (!answers[j]) missing.add(d);
        });
    }
    return missing;
}
