import ContactPage, { contactMetadata } from "~/site/pages/contact";

export const generateMetadata = () => contactMetadata("en");

export default function Page() {
    return <ContactPage locale="en" />;
}
