import TermsPage, { termsMetadata } from "~/site/pages/terms";

export const generateMetadata = () => termsMetadata("zh-CN");

export default function Page() {
    return <TermsPage locale="zh-CN" />;
}
