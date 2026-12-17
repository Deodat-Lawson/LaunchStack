import DocsPage, { docsMetadata } from "~/site/pages/docs";

export const generateMetadata = () => docsMetadata("zh-CN");

export default function Page() {
    return <DocsPage locale="zh-CN" />;
}
