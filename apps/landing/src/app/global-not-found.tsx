import { setRequestLocale } from "next-intl/server";

// The document comes first: it brings the site's global CSS, and Next orders
// the whole site's stylesheets by the first import that reaches each one. With
// the page first, a shared CSS module it uses landed before Tailwind and site.css
// on every page (the header broke at phone width).
import { RootDocument, rootViewport } from "~/site/shell/RootDocument";
import NotFoundPage, { notFoundMetadata } from "~/site/pages/not-found";

// The English 404, written to out/404.html (next.config.ts:
// experimental.globalNotFound). The site has two root layouts, so this file
// renders its own document. The static servers send it, with status 404, for
// anything that is not a page outside /zh-CN; unknown /zh-CN/... addresses
// get the Chinese one (app/(zh)/zh-CN/not-found).
// Next marks a not-found answer noindex itself, so the page's own robots
// line is left out rather than written twice.
export async function generateMetadata() {
    const metadata = await notFoundMetadata("en");
    delete metadata.robots;
    return metadata;
}
export const viewport = rootViewport;

export default function GlobalNotFound() {
    setRequestLocale("en");
    return (
        <RootDocument locale="en">
            <NotFoundPage locale="en" />
        </RootDocument>
    );
}
