import type { ReactNode } from "react";
import { setRequestLocale } from "next-intl/server";

import { RootDocument, rootMetadata, rootViewport } from "~/site/shell/RootDocument";

// The Chinese site, every page under /zh-CN: one of the site's two root
// layouts (the other is app/(en)). Each page here is a thin wrapper over the
// same module in src/site/pages as its English twin.
export const metadata = rootMetadata;
export const viewport = rootViewport;

export default function ChineseLayout({ children }: { children: ReactNode }) {
    setRequestLocale("zh-CN");
    return <RootDocument locale="zh-CN">{children}</RootDocument>;
}
