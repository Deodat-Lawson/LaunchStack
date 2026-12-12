import { describe, expect, it } from "vitest";

import { publicHttpsUrl, pageImages } from "./fetch";

describe("pageImages", () => {
    it("takes the share image and the touch icon a page declares, made absolute", () => {
        const html = `<html><head>
            <meta property="og:image" content="/img/hero.jpg">
            <link rel="icon" href="/favicon.ico">
            <link rel="apple-touch-icon" href="https://cdn.example.com/touch.png">
        </head><body>Hi</body></html>`;
        expect(pageImages(html, "https://acme.example/about")).toEqual({
            image: "https://acme.example/img/hero.jpg",
            icon: "https://cdn.example.com/touch.png",
        });
    });

    it("falls back to twitter:image and a plain icon, with any quoting", () => {
        const html = `<head><meta name='twitter:image' content='https://acme.example/t.png'/><link rel="shortcut icon" href=/f.png></head>`;
        expect(pageImages(html, "https://acme.example/")).toEqual({
            image: "https://acme.example/t.png",
            icon: "https://acme.example/f.png",
        });
    });

    it("keeps only https: no http, no data URIs, nothing guessed", () => {
        const html = `<head><meta property="og:image" content="http://acme.example/a.jpg"><link rel="icon" href="data:image/png;base64,AAA"></head>`;
        expect(pageImages(html, "https://acme.example/")).toEqual({ image: null, icon: null });
        expect(pageImages("<p>no head</p>", "https://acme.example/")).toEqual({
            image: null,
            icon: null,
        });
    });

    it("skips an unusable tag and takes the next good one", () => {
        const html = `<html><head>
            <meta property="og:image" content="http://acme.example/plain.jpg">
            <meta name="twitter:image" content="https://acme.example/card.jpg">
            <link rel="icon" href="data:image/png;base64,AAAA">
            <link rel="icon" href="https://acme.example/icon.png">
        </head></html>`;
        expect(pageImages(html, "https://acme.example/")).toEqual({
            image: "https://acme.example/card.jpg",
            icon: "https://acme.example/icon.png",
        });
    });
});

describe("publicHttpsUrl", () => {
    it("refuses addresses a viewer's browser should never be sent to", () => {
        const base = "https://acme.example/";
        for (const bad of [
            "https://10.0.0.1/x.png",
            "https://127.0.0.1/x.png",
            "https://[::1]/x.png",
            "https://localhost/x.png",
            "https://printer.local/x.png",
            "https://wiki.internal/x.png",
            "https://intranet/x.png",
            "https://localhost./x.png",
            "https://printer.local./x.png",
            "http://acme.example/x.png",
        ])
            expect(publicHttpsUrl(bad, base)).toBeNull();
        expect(publicHttpsUrl("/logo.png", base)).toBe("https://acme.example/logo.png");
    });
});
