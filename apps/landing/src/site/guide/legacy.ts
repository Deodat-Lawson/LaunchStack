import { GUIDES, LEGACY_GUIDE_IDS, guideHref, resolveGuide } from "./content";

/**
 * Old guide links.
 *
 * The guide used to be one page that picked its section on the server from
 * `/deployment?section=<id>`. The site is a static export now and every
 * section is a page of its own (`guideHref`), so nothing on the server reads
 * that query string any more. Bookmarks, search results, the product's own
 * help links and the retired ids in LEGACY_GUIDE_IDS still arrive in the old
 * shape. They are forwarded in the browser by LEGACY_SECTION_SCRIPT, which
 * runs inline while the guide's front page is parsed, before anything is
 * painted. Every move between the site's pages is a document navigation (the
 * site links with plain <a>), so that script sees every old link, including
 * one followed from inside the site.
 */

/** The page an old `?section=` value belongs to. Unknown values get the guide's front page. */
export function legacySectionPath(section: string): string {
    return guideHref(resolveGuide(section).id);
}

/**
 * Where `/deployment?<search>#<hash>` should go, or null when it carries no
 * `section`. Other query parameters and the fragment ride along.
 */
export function legacySectionTarget(search: string, hash = ""): string | null {
    const params = new URLSearchParams(search);
    const section = params.get("section");
    if (section === null) return null;
    params.delete("section");
    const rest = params.toString();
    return `${legacySectionPath(section)}${rest ? `?${rest}` : ""}${hash}`;
}

/** Every `?section=` value that has a page, current and retired, with that page's path. */
const SECTION_PATHS: Record<string, string> = Object.fromEntries(
    [...GUIDES.map(guide => guide.id), ...Object.keys(LEGACY_GUIDE_IDS)].map(id => [
        id,
        legacySectionPath(id),
    ])
);

/** JSON that is safe to place inside a <script> element. */
const inline = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/**
 * `legacySectionTarget` for the HTML parser: old-style syntax, no
 * dependencies, and inert without a `section` parameter. The page renders it
 * ahead of the guide, so it runs before any of the guide is on screen.
 * `prefix` is the language's address prefix ("" for English, "/zh-CN"), so
 * the Chinese guide forwards to its own pages.
 *
 * A link to another page leaves with `location.replace`, so Back never lands
 * on the old address. Chrome stops parsing a page the moment a script
 * navigates away from it, so the front page never appears; the `visibility`
 * line covers a browser that keeps parsing while it waits, and the timer
 * undoes it if the browser is still here 3 seconds later. A value with no
 * page of its own (unknown ids, and `main` itself) is already on the right
 * page, so only the address bar is corrected.
 */
export function legacySectionScript(prefix = ""): string {
    const paths = Object.fromEntries(
        Object.entries(SECTION_PATHS).map(([id, path]) => [id, `${prefix}${path}`])
    );
    const front = `${prefix}${guideHref(GUIDES[0]!.id)}`;
    return `(function(){try{var u=new URL(location.href),s=u.searchParams.get("section");if(s===null)return;var m=${inline(paths)},p=Object.prototype.hasOwnProperty.call(m,s)?m[s]:${inline(front)};u.searchParams.delete("section");var t=p+u.search+u.hash;if(p===u.pathname){history.replaceState(history.state,"",t);return}var d=document.documentElement;d.style.visibility="hidden";setTimeout(function(){d.style.visibility=""},3000);location.replace(t)}catch(e){}})();`;
}

/** The English guide's forward script (/deployment). */
export const LEGACY_SECTION_SCRIPT = legacySectionScript();
