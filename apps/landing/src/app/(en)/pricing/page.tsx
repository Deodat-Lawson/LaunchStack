import PricingPage, { pricingMetadata } from "~/site/pages/pricing";

export const generateMetadata = () => pricingMetadata("en");

export default function Page() {
    return <PricingPage locale="en" />;
}
