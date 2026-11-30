import AppPage, { appMetadata, appStaticParams } from "~/site/pages/app";

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
    return appStaticParams();
}

export async function generateMetadata({ params }: Props) {
    return appMetadata("zh-CN", (await params).slug);
}

export default async function Page({ params }: Props) {
    return <AppPage locale="zh-CN" slug={(await params).slug} />;
}
