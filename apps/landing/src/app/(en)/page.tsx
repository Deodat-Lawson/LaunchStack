import HomePage, { homeMetadata } from "~/site/pages/home";

export const generateMetadata = () => homeMetadata("en");

export default function Page() {
    return <HomePage locale="en" />;
}
