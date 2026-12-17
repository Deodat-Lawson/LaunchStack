import HomePage, { homeMetadata } from "~/site/pages/home";

export const generateMetadata = () => homeMetadata("zh-CN");

export default function Page() {
    return <HomePage locale="zh-CN" />;
}
