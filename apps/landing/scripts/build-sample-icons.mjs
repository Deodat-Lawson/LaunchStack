// Builds src/samples/icons.js: the icons the samples draw, as inline SVG
// strings, from the same two sources the rest of the product uses: Lucide's
// own icon data (read from the installed lucide-react) and the app's brand
// marks (apps/web/src/components/icons/brand.tsx). The samples are plain DOM,
// so they cannot render lucide-react components; this keeps one icon set.
// Usage (from the repo root): node apps/landing/scripts/build-sample-icons.mjs
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const pnpm = path.join(repo, "node_modules/.pnpm");
const lucideDir = path.join(
    pnpm,
    readdirSync(pnpm).find(d => d.startsWith("lucide-react@")),
    "node_modules/lucide-react/dist/esm/icons"
);

const LUCIDE =
    `zap folder folder-open users bot users-round pen-line hand-coins waypoints table-2 briefcase
settings chart-column network message-square-text search command arrow-right arrow-up-right arrow-left arrow-down
arrow-up check x plus minus chevron-down chevron-right chevron-left chevron-up sun moon menu file-text file-spreadsheet
file-audio file-video file-image file-code image globe link mic git-branch sparkles shield-check lock key-round share-2
copy download upload play pause rotate-ccw skip-forward clock calendar-check calendar book-open terminal server
database cpu hard-drive layers layout-grid panel-left columns-2 map route milestone flag target circle-dot circle
circle-check circle-alert triangle-alert info eye pencil trash-2 send at-sign mail building-2 landmark megaphone
flask-conical list-checks list quote hash heart external-link history bell filter sliders-horizontal gauge
wand-sparkles workflow table rows-3 message-square messages-square user user-round badge-check scale receipt
corner-down-right move-right grip-vertical ellipsis refresh-cw loader circle-help lightbulb compass map-pin
train-front git-merge shuffle pin archive languages palette keyboard monitor smartphone code-xml braces
scroll-text notebook-pen presentation shapes diamond square hexagon mouse-pointer-click hand thumbs-up thumbs-down
trending-up trending-down chart-line chart-bar wallet banknote tag tags bookmark file-check file-search
file-plus folder-plus cloud youtube-off audio-lines video package box boxes puzzle plug unplug power
circle-play circle-pause circle-stop step-forward fast-forward rewind maximize-2 minimize-2 expand shrink
panel-right panel-top sidebar text-cursor-input type heading list-ordered align-left pilcrow strikethrough
user-plus user-check user-cog users-2 contact id-card crown star award graduation-cap handshake
clipboard clipboard-check clipboard-list file-pen-line file-output file-input save undo-2 redo-2
circle-dashed circle-slash ban octagon-alert shield lock-open fingerprint scan-text scan-eye text-search
ship truck package-check store shopping-cart credit-card building factory landmark-icon
bluetooth wifi radio rss podcast newspaper book library notebook sticky-note
arrow-right-left arrows-up-from-line split merge git-fork git-pull-request
circle-arrow-right circle-arrow-left square-arrow-out-up-right
mouse-pointer pointer grab move
layout-dashboard layout-list layout-panel-left kanban gantt-chart
brain cog wrench hammer
`
        .split(/\s+/)
        .filter(Boolean);

const kebabAttr = s => s.replace(/[A-Z]/g, m => "-" + m.toLowerCase());
function nodeToSvg([tag, attrs]) {
    const a = Object.entries(attrs)
        .filter(([k]) => k !== "key")
        .map(([k, v]) => `${kebabAttr(k)}="${v}"`)
        .join(" ");
    return `<${tag} ${a}/>`;
}

const icons = {};
const missing = [];
for (const name of LUCIDE) {
    const file = path.join(lucideDir, `${name}.js`);
    if (!existsSync(file)) {
        missing.push(name);
        continue;
    }
    const src = readFileSync(file, "utf8");
    const m = src.match(/const __iconNode = (\[[\s\S]*?\]);\nconst /);
    if (!m) {
        missing.push(name + " (unparsed)");
        continue;
    }
    // The literal is plain data (arrays, strings, object literals).
    const nodes = Function(`"use strict"; return (${m[1]});`)();
    icons[name] = nodes.map(nodeToSvg).join("");
}

// Brand marks: the app draws them on a 20-unit grid at stroke 1.6.
const brandSrc = readFileSync(path.join(repo, "apps/web/src/components/icons/brand.tsx"), "utf8");
const brand = {};
const re =
    /export const (Icon\w+) = \(p: BrandIconProps\) => \(\s*<Ic \{\.\.\.p\}>([\s\S]*?)<\/Ic>/g;
let bm;
while ((bm = re.exec(brandSrc))) {
    const body = bm[2]
        .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
        .replace(
            /\b(strokeWidth|strokeLinecap|strokeLinejoin|fillRule|clipRule|strokeDasharray)=/g,
            (_, k) => kebabAttr(k) + "="
        )
        .replace(/=\{([\d.]+)\}/g, '="$1"')
        .replace(/\s+/g, " ")
        .trim();
    brand[bm[1].replace(/^Icon/, "").toLowerCase()] = body;
}

const out = `/*
 * Generated by apps/landing/scripts/build-sample-icons.mjs; do not edit.
 * Lucide icons are ISC licensed (lucide.dev); brand marks are redrawn from
 * apps/web/src/components/icons/brand.tsx.
 */
const L: Record<string, string> = ${JSON.stringify(icons)};
const B: Record<string, string> = ${JSON.stringify(brand)};
let uid = 0;

function attrs(size: number, cls?: string, label?: string): string {
    return (
        'width="' + String(size) + '" height="' + String(size) + '"' +
        (cls ? ' class="' + cls + '"' : "") +
        (label ? ' role="img" aria-label="' + label + '"' : ' aria-hidden="true" focusable="false"')
    );
}

/** A Lucide icon as an SVG string. An unknown name renders an empty box and never throws. */
export function LSIcon(name: string, size = 16, cls?: string, stroke = 1.75): string {
    return (
        "<svg " + attrs(size, cls) +
        ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + String(stroke) +
        '" stroke-linecap="round" stroke-linejoin="round">' + (L[name] ?? "") + "</svg>"
    );
}

/** A brand mark (drive, gmail, notion, github, slack and so on) as an SVG string. */
export function LSBrand(name: string, size = 16, cls?: string): string {
    return (
        "<svg " + attrs(size, cls) +
        ' viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
        (B[name] ?? "") + "</svg>"
    );
}

/** The two custom app marks, drawn as the app draws them. */
export function LSMark(name: string, size = 16, cls?: string): string {
    const body =
        name === "vantage"
            ? '<path d="M3 18.5 L9.5 8.5 L13.5 14 L16 11 L21 18.5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 18.5 H21" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/><circle cx="17.5" cy="6" r="1.9" fill="currentColor"/>'
            : '<circle cx="9.5" cy="12" r="6" stroke="currentColor" stroke-width="1.75"/><circle cx="14.5" cy="12" r="6" stroke="currentColor" stroke-width="1.75"/><path d="M12 6.55 A6 6 0 0 1 12 17.45 A6 6 0 0 1 12 6.55 Z" fill="currentColor"/>';
    return "<svg " + attrs(size, cls) + ' viewBox="0 0 24 24" fill="none">' + body + "</svg>";
}

/** Any app icon by name: "mark:vantage", "brand:github" or a Lucide name. */
export function LSAnyIcon(name: string | undefined, size = 16, cls?: string): string {
    if (!name) return "";
    if (name.startsWith("mark:")) return LSMark(name.slice(5), size, cls);
    if (name.startsWith("brand:")) return LSBrand(name.slice(6), size, cls);
    return LSIcon(name, size, cls);
}

/** The Launchstack mark. */
export function LSLogo(size = 28, label?: string): string {
    uid += 1;
    const id = "ls-mark-" + String(uid);
    return (
        "<svg " + attrs(size, "ls-logo", label) +
        ' viewBox="0 0 64 64"><defs><linearGradient id="' + id +
        '" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="oklch(0.55 0.2 295)"/><stop offset="55%" stop-color="oklch(0.4 0.2 290)"/><stop offset="100%" stop-color="oklch(0.24 0.13 285)"/></linearGradient></defs>' +
        '<rect x="4" y="4" width="56" height="56" rx="10" transform="rotate(-6 32 32)" fill="url(#' + id + ')"/>' +
        '<path d="M18 17 L18 47 L32 47" stroke="white" stroke-width="5" stroke-linecap="square" fill="none"/>' +
        '<path d="M46 18 L30 18 L30 32 L46 32 L46 46 L30 46" stroke="white" stroke-width="5" stroke-linecap="square" stroke-linejoin="miter" fill="none"/>' +
        '<circle cx="18" cy="54" r="2.4" fill="white" opacity="0.85"/></svg>'
    );
}

export const LSIconNames = Object.keys(L);
export const LSBrandNames = Object.keys(B);
`;
writeFileSync(path.join(repo, "apps/landing/src/samples/icons.ts"), out);
console.log(
    `icons: ${Object.keys(icons).length} lucide, ${Object.keys(brand).length} brand → apps/landing/src/samples/icons.ts (${(out.length / 1024).toFixed(1)} kB)`
);
console.log("brand names:", Object.keys(brand).join(", "));
if (missing.length) console.log("not in this Lucide version (skipped):", missing.join(", "));
