import DocsPage, { docsMetadata } from "~/site/pages/docs";

export const generateMetadata = () => docsMetadata("en");

export default function Page() {
    return <DocsPage locale="en" />;
}
