/**
 * Language links: /zh-CN/<page> and /en/<page> remember the language and
 * redirect to the page itself (src/i18n/languageLinks.ts).
 */

import { NextRequest } from "next/server";
import { getRelativeURL } from "next/dist/shared/lib/router/utils/relativize-url";

const mockGetSession = jest.fn<Promise<{ user: { id: string } } | null>, []>();

jest.mock("~/server/auth", () => ({
    getSessionFromHeaders: () => mockGetSession(),
}));

jest.mock("postgres", () =>
    jest.fn(() => {
        throw new Error("test database unavailable");
    })
);

import middleware from "~/middleware";
import { parseLocaleChoice, resolveLocale } from "~/i18n/locales";

function run(url: string, cookie?: string) {
    const req = new NextRequest(new URL(url), {
        headers: cookie ? { cookie } : {},
    });
    return middleware(req);
}

/** The Location a browser receives: Next sends a same-origin redirect relative. */
function browserLocation(response: Response | undefined, origin: string): string | null {
    const location = response?.headers.get("location");
    return location ? getRelativeURL(location, origin) : null;
}

function localeCookie(response: Response | undefined): string | undefined {
    return response?.headers.getSetCookie().find(cookie => cookie.startsWith("ls-locale="));
}

beforeEach(() => {
    mockGetSession.mockReset();
});

describe("language links", () => {
    it("opens the front door in Chinese and remembers it", async () => {
        const before = Date.now();
        const response = await run("http://localhost/zh-CN");

        expect(response?.status).toBe(307);
        expect(browserLocation(response, "http://localhost")).toBe("/");

        const cookie = localeCookie(response);
        expect(cookie).toBeDefined();
        const value = /^ls-locale=([^;]+)/.exec(cookie!)![1]!;
        const choice = parseLocaleChoice(`ls-locale=${value}`);
        expect(choice?.locale).toBe("zh-CN");
        expect(choice!.at).toBeGreaterThanOrEqual(before);
        expect(cookie).toMatch(/Path=\//);
        expect(cookie).toMatch(/Max-Age=31536000/);
        expect(cookie).toMatch(/SameSite=lax/i);
        // The workspace reads it from script to save it to the account.
        expect(cookie).not.toMatch(/HttpOnly/i);
        // Plain http (local dev) cannot hold a Secure cookie.
        expect(cookie).not.toMatch(/Secure/i);
    });

    it("keeps the page and its query, in any case of the code", async () => {
        const response = await run("http://localhost/zh-cn/signin?next=%2Femployer%2Fdocuments");
        expect(browserLocation(response, "http://localhost")).toBe(
            "/signin?next=%2Femployer%2Fdocuments"
        );
        expect(localeCookie(response)).toMatch(/^ls-locale=zh-CN\.\d+;/);
    });

    it("switches back to English with /en", async () => {
        const response = await run("http://localhost/en/employer/documents");
        expect(browserLocation(response, "http://localhost")).toBe("/employer/documents");
        expect(localeCookie(response)).toMatch(/^ls-locale=en\.\d+;/);
    });

    it("marks the cookie Secure over https", async () => {
        const response = await run("https://app.example.com/zh-CN/signin");
        expect(localeCookie(response)).toMatch(/Secure/);
    });

    it("never consults the session", async () => {
        await run("http://localhost/zh-CN/employer/documents", "better-auth.session_token=tok");
        expect(mockGetSession).not.toHaveBeenCalled();
    });

    it("wins over an older choice made in the language menu", async () => {
        const response = await run("http://localhost/zh-CN");
        const value = /^ls-locale=([^;]+)/.exec(localeCookie(response)!)![1]!;
        // The menu's shared-domain copy from earlier, and the link's new one.
        const header = `ls-locale=en.1700000000000; ls-locale=${value}`;
        expect(resolveLocale({ cookieHeader: header, acceptLanguage: "en-US" })).toBe("zh-CN");
    });

    it.each([
        ["http://localhost/zh-CN//evil.example", "/evil.example"],
        ["http://localhost/zh-CN///evil.example/x", "/evil.example/x"],
        // The URL parser reads a backslash in a path as a slash.
        ["http://localhost/zh-CN/\\evil.example", "/evil.example"],
    ])("never redirects %s to another host", async (url, expected) => {
        const response = await run(url);
        const location = browserLocation(response, "http://localhost");
        expect(location).toBe(expected);
        expect(new URL(location!, "https://app.example.com").host).toBe("app.example.com");
    });

    it.each(["/employer/documents", "/enterprise", "/zh", "/zh-TW/signin", "/signin"])(
        "leaves %s alone",
        async path => {
            const response = await run(`http://localhost${path}`);
            expect(localeCookie(response)).toBeUndefined();
        }
    );
});
