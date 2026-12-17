import PricingPage, { pricingMetadata } from "~/site/pages/pricing";

export const generateMetadata = () => pricingMetadata("zh-CN");

export default function Page() {
    return <PricingPage locale="zh-CN" />;
}
