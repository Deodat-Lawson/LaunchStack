// The site's pages as the outside world knows them, in both languages.
//
// smoke.test.mjs checks a served build against these lists, and
// site.test.ts checks the lists against the content model
// (src/site/content/model.ts), so an app or a job added to the model fails a
// test until it is listed, and so covered, here.
import { GUIDE_SECTIONS, guidePath } from "./guide-routes.mjs";

/**
 * Every app's address slug, in the model's order: /apps/<slug>.
 * @type {string[]}
 */
export const APP_SLUGS = [
    "chat",
    "knowledge",
    "mindmap",
    "extract",
    "scenarios",
    "meetings",
    "proposals",
    "investor-relations",
    "growth",
    "vantage",
    "sharing",
    "models",
    "assistants",
    "self-hosting",
];

/**
 * Every job, in the model's order: /jobs/<id>.
 * @type {string[]}
 */
export const JOB_IDS = [
    "answer",
    "contracts",
    "raise",
    "grant",
    "decide",
    "map",
    "buyers",
    "week",
    "assistant",
    "own",
];

/** The language prefixes: English at today's addresses, Chinese under /zh-CN. */
export const LANGUAGES = [
    { locale: "en", prefix: "" },
    { locale: "zh-CN", prefix: "/zh-CN" },
];

/**
 * A page's address in a language.
 * @param {string} prefix "" for English, "/zh-CN" for Chinese
 * @param {string} path the English path
 */
export const inLanguage = (prefix, path) =>
    prefix ? (path === "/" ? prefix : `${prefix}${path}`) : path;

/**
 * Every page's English path.
 * @type {string[]}
 */
export const PAGE_PATHS = [
    "/",
    ...APP_SLUGS.map(slug => `/apps/${slug}`),
    "/jobs",
    ...JOB_IDS.map(id => `/jobs/${id}`),
    "/pricing",
    ...GUIDE_SECTIONS.map(guidePath),
    "/whats-new",
    "/contact",
    "/privacy",
    "/terms",
];

/** Every page of the site, both languages. */
export const ALL_PAGES = LANGUAGES.flatMap(({ prefix }) =>
    PAGE_PATHS.map(path => inLanguage(prefix, path))
);
