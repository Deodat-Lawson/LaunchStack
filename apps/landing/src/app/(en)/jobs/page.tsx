import JobsPage, { jobsMetadata } from "~/site/pages/jobs";

export const generateMetadata = () => jobsMetadata("en");

export default function Page() {
    return <JobsPage locale="en" />;
}
