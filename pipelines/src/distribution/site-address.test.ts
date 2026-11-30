import { describe, expect, it } from "vitest";

import type { ReadablePage } from "@launchstack/tools/web-research";

import { createDomainCheck, missingDomains, withWwwFallback, wwwAddress } from "./site-address";

const page = (url: string, status = 200): ReadablePage => ({
    url,
    finalUrl: url,
    status,
    contentType: "text/html",
    title: null,
    text: "x",
    truncated: false,
    fetchedAt: new Date().toISOString(),
});

const dnsError = (code: string) => Object.assign(new Error(code), { code });

describe("www retry", () => {
    it("names the www address only for a bare host", () => {
        expect(wwwAddress("https://mol.co.jp/")).toBe("https://www.mol.co.jp/");
        expect(wwwAddress("https://www.mol.co.jp/")).toBeNull();
        expect(wwwAddress("https://localhost/")).toBeNull();
        expect(wwwAddress("not a url")).toBeNull();
    });

    it("asks again on www when the bare address fails or its home page errors", async () => {
        const asked: string[] = [];
        const read = withWwwFallback(async url => {
            asked.push(url);
            if (url === "https://mol.co.jp/") throw dnsError("ENOTFOUND");
            if (url === "https://gone.example/") return page(url, 404);
            return page(url);
        });

        expect((await read("https://mol.co.jp/")).finalUrl).toBe("https://www.mol.co.jp/");
        expect((await read("https://gone.example/")).finalUrl).toBe("https://www.gone.example/");
        expect(asked).toEqual([
            "https://mol.co.jp/",
            "https://www.mol.co.jp/",
            "https://gone.example/",
            "https://www.gone.example/",
        ]);
    });

    it("asks a deeper page once, and keeps the first answer when www errors too", async () => {
        const asked: string[] = [];
        const read = withWwwFallback(async url => {
            asked.push(url);
            return page(url, 404);
        });
        expect((await read("https://acme.example/contact")).status).toBe(404);
        expect((await read("https://acme.example/")).url).toBe("https://acme.example/");
        expect(asked).toEqual([
            "https://acme.example/contact",
            "https://acme.example/",
            "https://www.acme.example/",
        ]);
    });
});

describe("domain check", () => {
    it("says a domain is gone only when neither it nor www exists", async () => {
        const known = new Set(["alive.example", "www.wwwonly.example"]);
        const check = createDomainCheck({
            resolve: async host => {
                if (host.startsWith("slow")) throw dnsError("ETIMEOUT");
                if (host.endsWith("ipv6only.example")) throw dnsError("ENODATA");
                if (!known.has(host)) throw dnsError("ENOTFOUND");
                return ["192.0.2.1"];
            },
        });
        expect(await check("alive.example")).toBe(true);
        expect(await check("wwwonly.example")).toBe(true);
        expect(await check("gone.example")).toBe(false);
        // A resolver that does not answer never drops a company.
        expect(await check("slow.example")).toBe(true);
        // A name with no IPv4 address exists; it may have an IPv6 one.
        expect(await check("ipv6only.example")).toBe(true);
        expect(
            await missingDomains(["alive.example", "gone.example", "gone.example", ""], check)
        ).toEqual(new Set(["gone.example"]));
        expect(await missingDomains(["gone.example"], null)).toEqual(new Set());
    });
});
