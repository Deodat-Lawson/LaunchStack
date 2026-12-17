/**
 * The site's icons as one SVG sprite, /icons.svg, drawn from the same set the
 * samples use (src/samples/icons.ts: Lucide's own data, the app marks, the
 * brand marks). A page draws an icon with <svg><use href="/icons.svg?v=…#i-zap">,
 * about a hundred bytes, where an inline icon was more than a thousand, twice
 * over (in the HTML and again in the page's inline payload). The sprite's
 * address carries a hash of its content, so the static servers cache it for
 * good and a build that changes an icon changes the address.
 *
 * Server-only by use: app/icons.svg/route.ts writes the file at build time,
 * and src/site/icon.tsx asks for the address.
 */
import { createHash } from "node:crypto";

import { LSAnyIcon, LSBrandNames, LSIconNames } from "~/samples/icons";

/** Every icon name the sprite holds: Lucide names, "brand:<name>" and the two app marks. */
const NAMES = [
    ...LSIconNames,
    ...LSBrandNames.map(name => `brand:${name}`),
    "mark:growth",
    "mark:vantage",
];

/** The id of an icon's symbol in the sprite ("zap" → i-zap, "mark:growth" → i-mark-growth). */
export function symbolId(name: string): string {
    return `i-${name.replace(/[^a-z0-9-]/gi, "-")}`;
}

/** One icon as a <symbol>: its own drawing attributes (viewBox, stroke…), none of a placed icon's. */
function symbol(name: string): string {
    const match = /^<svg ([^>]*)>([\s\S]*)<\/svg>$/.exec(LSAnyIcon(name, 24));
    if (!match) return "";
    const own = ` ${match[1]}`.replace(
        /\s(width|height|class|aria-hidden|focusable|role|aria-label)="[^"]*"/g,
        ""
    );
    return `<symbol id="${symbolId(name)}"${own}>${match[2]}</symbol>`;
}

let built: { svg: string; version: string } | null = null;

/** The sprite and a short hash of it. */
export function iconSprite(): { svg: string; version: string } {
    if (!built) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg">${NAMES.map(symbol).join("")}</svg>`;
        built = { svg, version: createHash("sha256").update(svg).digest("hex").slice(0, 12) };
    }
    return built;
}

/** Where an icon is drawn from: the sprite's address with its version, and the symbol. */
export function iconHref(name: string): string {
    return `/icons.svg?v=${iconSprite().version}#${symbolId(name)}`;
}

/** Whether the sprite has an icon by this name. */
export function hasIcon(name: string): boolean {
    return NAMES.includes(name);
}
