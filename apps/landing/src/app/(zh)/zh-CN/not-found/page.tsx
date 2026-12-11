import NotFoundPage, { notFoundMetadata } from "~/site/pages/not-found";

// The Chinese 404. Not a page anyone is sent to by a link: the static
// servers (Caddyfile, scripts/serve-static.mjs) answer every unknown
// /zh-CN/... address with this file and status 404, and answer this address
// itself with 404 too.
export const generateMetadata = () => notFoundMetadata("zh-CN");

export default function Page() {
    return <NotFoundPage locale="zh-CN" />;
}
