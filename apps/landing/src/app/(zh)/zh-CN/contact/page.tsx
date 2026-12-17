import ContactPage, { contactMetadata } from "~/site/pages/contact";

export const generateMetadata = () => contactMetadata("zh-CN");

export default function Page() {
    return <ContactPage locale="zh-CN" />;
}
