import DocsPage, { docsMetadata, docsStaticParams } from "~/site/pages/docs";

type Props = { params: Promise<{ section: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
    return docsStaticParams();
}

export async function generateMetadata({ params }: Props) {
    return docsMetadata("en", (await params).section);
}

export default async function Page({ params }: Props) {
    return <DocsPage locale="en" section={(await params).section} />;
}
