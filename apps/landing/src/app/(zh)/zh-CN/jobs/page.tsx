import JobsPage, { jobsMetadata } from "~/site/pages/jobs";

export const generateMetadata = () => jobsMetadata("zh-CN");

export default function Page() {
    return <JobsPage locale="zh-CN" />;
}
