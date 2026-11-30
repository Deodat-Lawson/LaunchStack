import { setRequestLocale } from "next-intl/server";

import NotFoundPage, { notFoundMetadata } from "~/site/pages/not-found";
import { RootDocument, rootViewport } from "~/site/shell/RootDocument";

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
