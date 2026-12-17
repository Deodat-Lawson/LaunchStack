import AppPage, { appMetadata, appStaticParams } from "~/site/pages/app";

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
    return appStaticParams();
}

export async function generateMetadata({ params }: Props) {
    return appMetadata("en", (await params).slug);
}

export default async function Page({ params }: Props) {
    return <AppPage locale="en" slug={(await params).slug} />;
}
