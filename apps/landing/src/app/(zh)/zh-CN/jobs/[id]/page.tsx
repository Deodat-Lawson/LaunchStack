import JobPage, { jobMetadata, jobStaticParams } from "~/site/pages/job";

type Props = { params: Promise<{ id: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
    return jobStaticParams();
}

export async function generateMetadata({ params }: Props) {
    return jobMetadata("zh-CN", (await params).id);
}

export default async function Page({ params }: Props) {
    return <JobPage locale="zh-CN" id={(await params).id} />;
}
