import type { ReactNode } from "react";
import { setRequestLocale } from "next-intl/server";

import { RootDocument, rootMetadata, rootViewport } from "~/site/shell/RootDocument";

// The English site, at today's addresses: one of the site's two root
// layouts (the other is app/(zh), the Chinese site under /zh-CN). Each page
// here is a thin wrapper over its module in src/site/pages.
export const metadata = rootMetadata;
export const viewport = rootViewport;

export default function EnglishLayout({ children }: { children: ReactNode }) {
    setRequestLocale("en");
    return <RootDocument locale="en">{children}</RootDocument>;
}
