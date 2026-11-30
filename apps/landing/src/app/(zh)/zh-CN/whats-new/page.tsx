import WhatsNewPage, { whatsNewMetadata } from "~/site/pages/whats-new";

export const generateMetadata = () => whatsNewMetadata("zh-CN");

export default function Page() {
    return <WhatsNewPage locale="zh-CN" />;
}
