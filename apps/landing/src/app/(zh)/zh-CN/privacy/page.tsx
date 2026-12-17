import PrivacyPage, { privacyMetadata } from "~/site/pages/privacy";

export const generateMetadata = () => privacyMetadata("zh-CN");

export default function Page() {
    return <PrivacyPage locale="zh-CN" />;
}
