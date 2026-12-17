import TermsPage, { termsMetadata } from "~/site/pages/terms";

export const generateMetadata = () => termsMetadata("en");

export default function Page() {
    return <TermsPage locale="en" />;
}
