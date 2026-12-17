import WhatsNewPage, { whatsNewMetadata } from "~/site/pages/whats-new";

export const generateMetadata = () => whatsNewMetadata("en");

export default function Page() {
    return <WhatsNewPage locale="en" />;
}
