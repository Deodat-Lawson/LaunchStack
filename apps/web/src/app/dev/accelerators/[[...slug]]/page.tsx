import { notFound } from "next/navigation";

import { devRoutesEnabled } from "../../enabled";
import { AcceleratorsPreview } from "../AcceleratorsPreview";

export const dynamic = "force-dynamic";

/**
 * Auth-free harness for Accelerators. The real tab, the same `AcceleratorsTool`
 * the workspace will mount, runs here over an in-memory simulator of
 * `/api/accelerators/*`, so the Programs list, a Program's page, scoring and the
 * tracker can be worked on without a backend or a login. The URL picks the screen:
 * `/dev/accelerators/programs/y-combinator` opens that Program,
 * `/dev/accelerators/tracker` the tracker.
 */
export default async function AcceleratorsPreviewPage({
    params,
    searchParams,
}: {
    params: Promise<{ slug?: string[] }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    if (!devRoutesEnabled()) notFound();
    const [{ slug = [] }, query] = await Promise.all([params, searchParams]);
    // `?reset=1` is the harness's own; anything else rides into the tab.
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
        if (key === "reset") continue;
        if (Array.isArray(value)) value.forEach(v => search.append(key, v));
        else if (value !== undefined) search.set(key, value);
    }
    const qs = search.toString();
    return (
        <AcceleratorsPreview
            at={`/${slug.map(encodeURIComponent).join("/")}${qs ? `?${qs}` : ""}`}
            reset={query.reset === "1"}
        />
    );
}
